import { EntrySemanticsSchema, StageKindSchema } from '@waggle/contracts/enums';
import { type Database, type TenantTx, withTenantTx } from '@waggle/db';
import { type Selectable, sql } from 'kysely';
import { v7 as uuidv7 } from 'uuid';
import { z } from 'zod';
import {
  type Actor, ADMIN_ROLES, authenticate, authorizeProgram, authorizeRow, parseId, READ_ROLES, requireStepUp, WRITE_ROLES, writeAudit,
} from '../programs/_shared/access';
import { programSupports } from '../programs/_shared/capabilities';
import { rejectIfInUse } from '../programs/_shared/db-errors';
import { IdSchema, KeySchema, LabelSchema, PositionSchema, ProgramQuerySchema } from '../programs/_shared/fields';
import {
  assertNotEmpty, conflict, json, noContent, notFound, readBody, readQuery, route, type RouteDeps, unprocessable,
} from '../programs/_shared/http';

const SectionSchema = z.strictObject({ section_key: KeySchema, label: LabelSchema, position: PositionSchema });
type Section = z.infer<typeof SectionSchema>;

const editableShape = {
  label: LabelSchema,
  position: PositionSchema,
  stage_kind: StageKindSchema,
  is_terminal: z.boolean(),
  is_reversible: z.boolean(),
  is_funnel_eligible: z.boolean(),
  is_repeatable: z.boolean(),
  is_decision_blind: z.boolean(),
  supports_section_progress: z.boolean(),
};
const optionalShape = {
  is_primary_goal: z.boolean().optional(),
  /** Follows from is_repeatable. Accepted so that a client can send back what it read. */
  entry_semantics: EntrySemanticsSchema.optional(),
  sections: z.array(SectionSchema).max(50).optional(),
};
const CreateStageSchema = z.strictObject({ program_id: IdSchema, key: KeySchema, ...editableShape, ...optionalShape });
const PatchStageSchema = z.strictObject({ key: KeySchema, ...editableShape, ...optionalShape }).partial();

type StageRow = Selectable<Database['program_stage']>;

/** Sections track a draft that starts after sign-up, so creating the account is never one (V3 §2.3). */
const ACCOUNT_CREATION_KEYS = ['account', 'account_created', 'account_creation', 'create_account'];

export function createStageHandlers(injected?: RouteDeps) {
  return {
    collection: {
      GET: route<RouteDeps, unknown>(injected, async (request, deps) => {
        const actor = await authenticate(request, deps);
        const query = readQuery(request, ProgramQuerySchema);
        const programId = await authorizeProgram(deps, actor, READ_ROLES, query.program_id);
        const items = await withTenantTx(deps.db, actor.orgId, async (trx) => {
          const stages = await trx
            .selectFrom('program_stage')
            .selectAll()
            .where('org_id', '=', actor.orgId)
            .where('program_id', '=', programId)
            .orderBy('position')
            .orderBy('key')
            .execute();
          const sections = await trx
            .selectFrom('program_stage_section')
            .select(['stage_id', 'section_key', 'label', 'position'])
            .where('org_id', '=', actor.orgId)
            .where('program_id', '=', programId)
            .orderBy('position')
            .orderBy('section_key')
            .execute();
          return stages.map((stage) => toDto(stage, sections.filter((section) => section.stage_id === stage.id)));
        });
        return json({ items });
      }),

      POST: route<RouteDeps, unknown>(injected, async (request, deps) => {
        const actor = await authenticate(request, deps);
        const { sections = [], entry_semantics, ...input } = await readBody(request, CreateStageSchema);
        await authorizeProgram(deps, actor, WRITE_ROLES, input.program_id);
        assertEntrySemantics(input.is_repeatable, entry_semantics);
        const dto = await withTenantTx(deps.db, actor.orgId, async (trx) => {
          if (input.is_repeatable) await assertRepeatsSupported(trx, actor.orgId, input.program_id);
          if (input.is_decision_blind) await assertBlindnessSupported(trx, actor.orgId, input.program_id);
          const stage = await trx
            .insertInto('program_stage')
            .values({ org_id: actor.orgId, id: uuidv7(), ...input, entry_semantics: semanticsOf(input.is_repeatable) })
            .returningAll()
            .executeTakeFirstOrThrow();
          await replaceSections(trx, stage, sections);
          return loadDto(trx, stage);
        });
        return json(dto, 201);
      }),
    },

    item: {
      GET: route(injected, async (request, deps, params) => {
        const actor = await authenticate(request, deps);
        await authorizeRow(deps, actor, READ_ROLES, 'program_stage', params.id);
        const dto = await withTenantTx(deps.db, actor.orgId, async (trx) => {
          const stage = await trx
            .selectFrom('program_stage')
            .selectAll()
            .where('org_id', '=', actor.orgId)
            .where('id', '=', parseId(params.id))
            .executeTakeFirstOrThrow(notFound);
          return loadDto(trx, stage);
        });
        return json(dto);
      }),

      PATCH: route(injected, async (request, deps, params) => {
        const actor = await authenticate(request, deps);
        const programId = await authorizeRow(deps, actor, WRITE_ROLES, 'program_stage', params.id);
        const id = parseId(params.id);
        const patch = await readBody(request, PatchStageSchema);
        assertNotEmpty(patch);
        const { sections, entry_semantics, ...columns } = patch;
        // Showing a decision-blind stage reveals its counts to every reader, so it takes what switching the
        // program's own setting takes. Checked here, because the guard needs a connection of its own.
        const mayReveal = columns.is_decision_blind === false && (await isDecisionBlind(deps, actor, id));
        if (mayReveal) {
          await deps.authGuard.requireRole({ userId: actor.userId, orgId: actor.orgId, programId }, ADMIN_ROLES);
          requireStepUp(deps, actor);
        }

        const dto = await withTenantTx(deps.db, actor.orgId, async (trx) => {
          const before = await trx
            .selectFrom('program_stage')
            .selectAll()
            .where('org_id', '=', actor.orgId)
            .where('id', '=', id)
            .forUpdate()
            .executeTakeFirstOrThrow(notFound);
          const reveals = before.is_decision_blind && columns.is_decision_blind === false;
          if (reveals && !mayReveal) {
            throw conflict('stage_blindness_changed', 'This stage has just been made decision-blind. Reload the page and try again.');
          }
          const isRepeatable = columns.is_repeatable ?? before.is_repeatable;
          assertEntrySemantics(isRepeatable, entry_semantics);
          if (isRepeatable && !before.is_repeatable) await assertRepeatsSupported(trx, actor.orgId, programId);
          if (columns.is_decision_blind && !before.is_decision_blind) await assertBlindnessSupported(trx, actor.orgId, programId);
          const changesIdentity = (columns.key ?? before.key) !== before.key || isRepeatable !== before.is_repeatable;
          if (changesIdentity && (await hasConversions(trx, before))) {
            throw conflict('stage_in_use', 'Key and repeatability are fixed once a conversion has entered this stage.');
          }
          // Choosing a goal moves it: the partial unique index allows one per program.
          if (columns.is_primary_goal) {
            await trx
              .updateTable('program_stage')
              .set({ is_primary_goal: false })
              .where('org_id', '=', actor.orgId)
              .where('program_id', '=', programId)
              .where('id', '<>', id)
              .where('is_primary_goal', '=', true)
              .execute();
          }
          const stage = await trx
            .updateTable('program_stage')
            .set({ ...columns, entry_semantics: semanticsOf(isRepeatable) })
            .where('org_id', '=', actor.orgId)
            .where('id', '=', id)
            .returningAll()
            .executeTakeFirstOrThrow(notFound);
          if (sections) await replaceSections(trx, stage, sections);
          else if (!stage.supports_section_progress) await replaceSections(trx, stage, []);
          if (reveals) {
            await writeAudit(trx, actor, {
              action: 'privacy_mode.changed', target_type: 'program_stage', target_id: stage.id,
              metadata: { from_is_decision_blind: true, to_is_decision_blind: false },
            });
          }
          return loadDto(trx, stage);
        });
        return json(dto);
      }),

      DELETE: route(injected, async (request, deps, params) => {
        const actor = await authenticate(request, deps);
        await authorizeRow(deps, actor, WRITE_ROLES, 'program_stage', params.id);
        const id = parseId(params.id);
        await rejectIfInUse(
          withTenantTx(deps.db, actor.orgId, async (trx) => {
            await trx.deleteFrom('program_stage_section').where('org_id', '=', actor.orgId).where('stage_id', '=', id).execute();
            await trx.deleteFrom('program_stage').where('org_id', '=', actor.orgId).where('id', '=', id).execute();
          }),
        );
        return noContent();
      }),
    },
  };
}

async function isDecisionBlind({ db }: RouteDeps, { orgId }: Actor, id: string): Promise<boolean> {
  const stage = await withTenantTx(db, orgId, (trx) =>
    trx.selectFrom('program_stage').select('is_decision_blind').where('org_id', '=', orgId).where('id', '=', id).executeTakeFirst(),
  );
  return stage?.is_decision_blind ?? false;
}

const semanticsOf = (isRepeatable: boolean) => (isRepeatable ? 'repeatable' : 'first_entry_only');

function assertEntrySemantics(isRepeatable: boolean, claimed: string | undefined): void {
  if (claimed !== undefined && claimed !== semanticsOf(isRepeatable)) {
    throw unprocessable('entry_semantics_mismatch', 'A stage is repeatable exactly when its entry semantics are repeatable.');
  }
}

/** A repeat needs an instance_key, which only a connector with this capability sends (V3 §2.4, §5.4). */
async function assertRepeatsSupported(trx: TenantTx, orgId: string, programId: string): Promise<void> {
  if (!(await programSupports(trx, orgId, programId, 'supports_repeat_conversions', { includeOrgWide: true }))) {
    throw unprocessable('repeat_conversions_unsupported', 'No active connection of this program reports repeat conversions.');
  }
}

/** Only a connector with this capability keeps decisions away from marketing (V3 §2.4). */
async function assertBlindnessSupported(trx: TenantTx, orgId: string, programId: string): Promise<void> {
  if (!(await programSupports(trx, orgId, programId, 'supports_decision_blindness', { includeOrgWide: true }))) {
    throw unprocessable('decision_blindness_unsupported', 'No active connection of this program supports decision blindness.');
  }
}

async function hasConversions(trx: TenantTx, stage: StageRow): Promise<boolean> {
  const row = await trx
    .selectFrom('conversion')
    .select('id')
    .where('org_id', '=', stage.org_id)
    .where('program_id', '=', stage.program_id)
    .where('stage_id', '=', stage.id)
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}

/** Makes `sections` the stage's complete list. A section that a conversion already refers to cannot go. */
async function replaceSections(trx: TenantTx, stage: StageRow, sections: readonly Section[]): Promise<void> {
  if (sections.length > 0) await assertSectionsAllowed(trx, stage, sections);
  const keys = sections.map((section) => section.section_key);

  const { rows: blocked } = await sql`
    select 1 from program_stage_section s
    where s.org_id = ${stage.org_id} and s.stage_id = ${stage.id} and s.section_key <> all(${keys}::text[])
      and exists (
        select 1 from conversion c
        where c.org_id = s.org_id and c.program_id = s.program_id and c.stage_id = s.stage_id
          and (s.section_key = any(c.completed_section_keys) or s.section_key = c.current_section_key))
    limit 1
  `.execute(trx);
  if (blocked.length > 0) {
    throw conflict('section_in_use', 'Someone has already worked on a section that this change would remove.');
  }

  await sql`
    delete from program_stage_section
    where org_id = ${stage.org_id} and stage_id = ${stage.id} and section_key <> all(${keys}::text[])
  `.execute(trx);
  if (sections.length === 0) return;
  await trx
    .insertInto('program_stage_section')
    .values(sections.map((section) => ({ org_id: stage.org_id, id: uuidv7(), program_id: stage.program_id, stage_id: stage.id, ...section })))
    .onConflict((conflicting) =>
      conflicting
        .columns(['org_id', 'stage_id', 'section_key'])
        .doUpdateSet((eb) => ({ label: eb.ref('excluded.label'), position: eb.ref('excluded.position') })),
    )
    .execute();
}

async function assertSectionsAllowed(trx: TenantTx, stage: StageRow, sections: readonly Section[]): Promise<void> {
  if (!stage.supports_section_progress) {
    throw unprocessable('sections_unsupported', 'Only a stage with section progress can have sections.');
  }
  const keys = sections.map((section) => section.section_key);
  if (new Set(keys).size !== keys.length) throw unprocessable('duplicate_section', 'Each section key can appear only once.');
  // A stage such as account creation is reported on its own and would count twice as a section.
  const stages = await trx
    .selectFrom('program_stage')
    .select('key')
    .where('org_id', '=', stage.org_id)
    .where('program_id', '=', stage.program_id)
    .where('key', 'in', keys)
    .execute();
  if (stages.length > 0 || keys.some((key) => ACCOUNT_CREATION_KEYS.includes(key.replaceAll('-', '_')))) {
    throw unprocessable('section_not_allowed', 'Account creation and other stages cannot be sections.');
  }
}

async function loadDto(trx: TenantTx, stage: StageRow) {
  const sections = await trx
    .selectFrom('program_stage_section')
    .select(['section_key', 'label', 'position'])
    .where('org_id', '=', stage.org_id)
    .where('stage_id', '=', stage.id)
    .orderBy('position')
    .orderBy('section_key')
    .execute();
  return toDto(stage, sections);
}

function toDto({ org_id: _orgId, ...stage }: StageRow, sections: readonly Section[]) {
  return { ...stage, sections: sections.map(({ section_key, label, position }) => ({ section_key, label, position })) };
}
