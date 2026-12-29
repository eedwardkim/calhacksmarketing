import { forcesM0, readStoredManifest } from '@waggle/connector-sdk';
import { STEP_UP_MUTATION_MAX_AGE_S } from '@waggle/contracts/constants';
import { type ProgramSettings, ProgramSettingsSchema } from '@waggle/contracts/dtos';
import { AudienceAgePolicySchema, CookieModeSchema, PrivacyModeSchema, ProgramStateSchema } from '@waggle/contracts/enums';
import { CurrencySchema, IanaTimezoneSchema, Iso8601Schema } from '@waggle/contracts/primitives';
import { type Database, type TenantTx, withTenantTx } from '@waggle/db';
import type { Selectable } from 'kysely';
import { v7 as uuidv7 } from 'uuid';
import { z } from 'zod';
import { type Actor, ADMIN_ROLES, authenticate, authorizeProgram, parseId, READ_ROLES, writeAudit } from './_shared/access';
import { rejectIfInUse } from './_shared/db-errors';
import { LabelSchema, MAX_INT4 } from './_shared/fields';
import { assertNotEmpty, json, noContent, notFound, readBody, route, type RouteDeps, type RouteHandler, unprocessable } from './_shared/http';

type ProgramRow = Selectable<Database['program']>;

const settingsShape = {
  name: LabelSchema,
  series_key: LabelSchema.nullable(),
  timezone: IanaTimezoneSchema,
  currency: CurrencySchema,
  /** Null means cash-only: labor is then never priced, not priced at zero. */
  default_labor_rate_cents: z.int().min(0).max(MAX_INT4).nullable(),
  allow_bare_fallback: z.boolean(),
  decision_blindness_enabled: z.boolean(),
  privacy_policy_approved_at: Iso8601Schema.nullable(),
  privacy_policy_version: LabelSchema.nullable(),
  current_state: ProgramStateSchema,
  program_end_at: Iso8601Schema.nullable(),
};

/** No other HTTP route may change these, and changing them needs a fresh sign-in (V3 §5.2). */
const governedShape = {
  privacy_mode: PrivacyModeSchema,
  cookie_mode: CookieModeSchema,
  audience_age_policy: AudienceAgePolicySchema,
  review_window_active: z.boolean(),
};
const GOVERNED_FIELDS = Object.keys(governedShape);

const SlugSchema = z.string().max(64).regex(/^[a-z0-9][a-z0-9-]*$/);

const PatchProgramSchema = z.strictObject({ slug: SlugSchema, ...settingsShape, ...governedShape }).partial();

const { name, timezone, currency, ...optionalSettings } = settingsShape;
const CreateProgramSchema = z.strictObject({
  slug: SlugSchema,
  name,
  timezone,
  currency,
  // The column has no default: somebody has to state who the audience is.
  audience_age_policy: AudienceAgePolicySchema,
  privacy_mode: PrivacyModeSchema.default('M0'),
  cookie_mode: CookieModeSchema.default('off'),
  ...z.object(optionalSettings).partial().shape,
});

export interface ProgramHandlers {
  collection: { GET: RouteHandler<unknown>; POST: RouteHandler<unknown> };
  item: { GET: RouteHandler<{ id: string }>; PATCH: RouteHandler<{ id: string }>; DELETE: RouteHandler<{ id: string }> };
}

export function createProgramHandlers(injected?: RouteDeps): ProgramHandlers {
  return {
    collection: {
      GET: route(injected, async (request, deps) => {
        const actor = await authenticate(request, deps);
        await deps.authGuard.requireRole({ userId: actor.userId, orgId: actor.orgId }, READ_ROLES);
        const rows = await withTenantTx(deps.db, actor.orgId, (trx) =>
          trx.selectFrom('program').selectAll().where('org_id', '=', actor.orgId).orderBy('name').orderBy('id').execute(),
        );
        return json({ items: rows.map(toProgramSettings) });
      }),

      POST: route(injected, async (request, deps) => {
        const actor = await authenticate(request, deps);
        await deps.authGuard.requireRole({ userId: actor.userId, orgId: actor.orgId }, ADMIN_ROLES);
        requireStepUp(deps, actor);
        const input = await readBody(request, CreateProgramSchema);
        const program = await withTenantTx(deps.db, actor.orgId, async (trx) => {
          const row = await trx
            .insertInto('program')
            .values({ org_id: actor.orgId, id: uuidv7(), ...input })
            .returningAll()
            .executeTakeFirstOrThrow();
          // A program that starts out tracking people leaves the same trail as one switched to it later.
          if (row.privacy_mode !== 'M0') await auditPrivacy(trx, actor, null, row);
          return row;
        });
        return json(toProgramSettings(program), 201);
      }),
    },

    item: {
      GET: route(injected, async (request, deps, params) => {
        const actor = await authenticate(request, deps);
        const id = await authorizeProgram(deps, actor, READ_ROLES, parseId(params.id));
        const row = await withTenantTx(deps.db, actor.orgId, (trx) => findProgram(trx, actor.orgId, id));
        if (!row) throw notFound();
        return json(toProgramSettings(row));
      }),

      PATCH: route(injected, async (request, deps, params) => {
        const actor = await authenticate(request, deps);
        const id = await authorizeProgram(deps, actor, ADMIN_ROLES, parseId(params.id));
        const patch = await readBody(request, PatchProgramSchema);
        assertNotEmpty(patch);
        if (GOVERNED_FIELDS.some((field) => field in patch)) requireStepUp(deps, actor);

        const program = await withTenantTx(deps.db, actor.orgId, async (trx) => {
          // Locked, so the audit entry names the value that this request really replaced. Not FOR UPDATE: a new
          // role grant holds the mutex of V3 §5.2 while its foreign key waits for that lock, and opening the
          // review window waits for the mutex (40P01).
          const before = await trx
            .selectFrom('program')
            .selectAll()
            .where('org_id', '=', actor.orgId)
            .where('id', '=', id)
            .forNoKeyUpdate()
            .executeTakeFirst();
          if (!before) throw notFound();
          // Changing a key column takes the row lock that the comment above rules out (V3 §5.2).
          if (patch.slug !== undefined && patch.slug !== before.slug && patch.review_window_active && !before.review_window_active) {
            throw unprocessable('slug_change_with_review_window', 'Change the slug and open the review window in two separate requests.');
          }
          if ('privacy_mode' in patch || 'cookie_mode' in patch) await assertConnectionsAllowMode(trx, actor.orgId, { ...before, ...patch });
          const after = await trx
            .updateTable('program')
            .set(patch)
            .where('org_id', '=', actor.orgId)
            .where('id', '=', id)
            .returningAll()
            .executeTakeFirstOrThrow();
          await auditChanges(trx, actor, before, after);
          return after;
        });
        return json(toProgramSettings(program));
      }),

      DELETE: route(injected, async (request, deps, params) => {
        const actor = await authenticate(request, deps);
        const id = await authorizeProgram(deps, actor, ADMIN_ROLES, parseId(params.id));
        requireStepUp(deps, actor);
        // Only an unused program can go: every dependent table refers to it without a cascade.
        await rejectIfInUse(
          withTenantTx(deps.db, actor.orgId, async (trx) => {
            // The foreign key check locks these rows too, but only after the program. The settings API locks a
            // connection first and its program second, so in that order the two could deadlock (40P01).
            await trx
              .selectFrom('connection')
              .select('id')
              .where('org_id', '=', actor.orgId)
              .where('program_id', '=', id)
              .forKeyShare()
              .execute();
            await trx.deleteFrom('program').where('org_id', '=', actor.orgId).where('id', '=', id).execute();
          }),
        );
        return noContent();
      }),
    },
  };
}

function requireStepUp(deps: RouteDeps, actor: Actor): void {
  deps.authGuard.assertStepUp(actor.authTimeUnix, STEP_UP_MUTATION_MAX_AGE_S, Math.floor(Date.now() / 1000));
}

/**
 * A connection for a minor audience keeps its program at M0 with cookies off (V3 §2.4). One whose manifest is
 * damaged does too, because its age policy is not known. The caller holds the lock on the program row, which a
 * new connection of this kind waits for; locking connections here would reverse the order of the settings API.
 */
async function assertConnectionsAllowMode(
  trx: TenantTx, orgId: string, program: Pick<ProgramRow, 'id' | 'privacy_mode' | 'cookie_mode'>,
): Promise<void> {
  if (program.privacy_mode === 'M0' && program.cookie_mode === 'off') return;
  const connections = await trx
    .selectFrom('connection')
    .select('capability_manifest_json')
    .where('org_id', '=', orgId)
    .where('program_id', '=', program.id)
    .where('status', '<>', 'disabled')
    .execute();
  const locked = connections.some(({ capability_manifest_json }) => {
    const stored = readStoredManifest(capability_manifest_json);
    return !stored.valid || forcesM0(stored.manifest);
  });
  if (locked) {
    throw unprocessable('under_18_requires_m0', 'A connection of this program requires privacy mode M0 with cookies off. Check its age policy or disable it first.');
  }
}

function findProgram(trx: TenantTx, orgId: string, id: string): Promise<ProgramRow | undefined> {
  return trx.selectFrom('program').selectAll().where('org_id', '=', orgId).where('id', '=', id).executeTakeFirst();
}

async function auditChanges(trx: TenantTx, actor: Actor, before: ProgramRow, after: ProgramRow): Promise<void> {
  if (
    before.privacy_mode !== after.privacy_mode ||
    before.cookie_mode !== after.cookie_mode ||
    before.audience_age_policy !== after.audience_age_policy
  ) {
    await auditPrivacy(trx, actor, before, after);
  }
  const target = { target_type: 'program', target_id: after.id };
  if (before.review_window_active !== after.review_window_active) {
    await writeAudit(trx, actor, {
      ...target, action: 'review_window.changed', metadata: { from: before.review_window_active, to: after.review_window_active },
    });
  }
  if (before.current_state !== after.current_state) {
    await writeAudit(trx, actor, {
      ...target, action: 'program.state_changed', metadata: { from: before.current_state, to: after.current_state },
    });
  }
}

function auditPrivacy(trx: TenantTx, actor: Actor, before: ProgramRow | null, after: ProgramRow): Promise<void> {
  return writeAudit(trx, actor, {
    action: 'privacy_mode.changed',
    target_type: 'program',
    target_id: after.id,
    metadata: {
      from_privacy_mode: before?.privacy_mode ?? null,
      to_privacy_mode: after.privacy_mode,
      from_cookie_mode: before?.cookie_mode ?? null,
      to_cookie_mode: after.cookie_mode,
      from_audience_age_policy: before?.audience_age_policy ?? null,
      to_audience_age_policy: after.audience_age_policy,
    },
  });
}

/** The contract is strict, so internal columns such as goals_json cannot slip into a response. */
function toProgramSettings(row: ProgramRow): ProgramSettings {
  return ProgramSettingsSchema.parse({
    id: row.id,
    slug: row.slug,
    name: row.name,
    series_key: row.series_key,
    timezone: row.timezone,
    currency: row.currency,
    default_labor_rate_cents: row.default_labor_rate_cents,
    privacy_mode: row.privacy_mode,
    cookie_mode: row.cookie_mode,
    allow_bare_fallback: row.allow_bare_fallback,
    current_state: row.current_state,
    review_window_active: row.review_window_active,
    decision_blindness_enabled: row.decision_blindness_enabled,
    audience_age_policy: row.audience_age_policy,
    privacy_policy_approved_at: row.privacy_policy_approved_at?.toISOString() ?? null,
    privacy_policy_version: row.privacy_policy_version,
    program_end_at: row.program_end_at?.toISOString() ?? null,
  });
}
