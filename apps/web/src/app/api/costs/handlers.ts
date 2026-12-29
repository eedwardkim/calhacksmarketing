import { AllocationModeSchema, EntryKindSchema, ScopeKindSchema } from '@waggle/contracts/enums';
import { CalendarDaySchema, CurrencySchema } from '@waggle/contracts/primitives';
import { type Database, type TenantTx, withTenantTx } from '@waggle/db';
import { type Selectable, sql } from 'kysely';
import { v7 as uuidv7 } from 'uuid';
import { z } from 'zod';
import { type Actor, authenticate, authorizeProgram, authorizeRow, parseId, READ_ROLES, WRITE_ROLES, writeAudit } from '../programs/_shared/access';
import { IdSchema, LabelSchema, ProgramQuerySchema } from '../programs/_shared/fields';
import { json, noContent, notFound, readBody, readQuery, route, type RouteDeps, unprocessable } from '../programs/_shared/http';

/** What a person may claim about a figure they enter. Platform data arrives through connectors only. */
const EnteredProvenanceSchema = z.enum(['client_supplied', 'first_party', 'estimated']);

/** Far above any real budget, and low enough that no sum or product leaves the safe integer range. */
const AmountSchema = z.int().min(0).max(1_000_000_000_000);
const LaborSchema = z.int().min(0).max(10_000_000);

const CreateCostSchema = z.strictObject({
  program_id: IdSchema,
  scope_kind: ScopeKindSchema,
  source_bucket_id: IdSchema.nullable().default(null),
  placement_ref_id: IdSchema.nullable().default(null),
  campaign_id: IdSchema.nullable().default(null),
  drop_key: LabelSchema.nullable().default(null),
  period_start: CalendarDaySchema,
  period_end: CalendarDaySchema,
  entry_kind: EntryKindSchema,
  allocation_mode: AllocationModeSchema.default('additive'),
  replaces_preset: z.boolean().default(false),
  cash_cents: AmountSchema,
  labor_minutes: LaborSchema.default(0),
  /** Defaults to the program's rate and is stored with the entry, so a later rate change is not retroactive. */
  labor_rate_cents: LaborSchema.nullable().optional(),
  in_kind_cents: AmountSchema.default(0),
  currency: CurrencySchema.optional(),
  provenance: EnteredProvenanceSchema.default('client_supplied'),
  note: z.string().trim().max(2000).nullable().default(null),
});
type CreateCost = z.infer<typeof CreateCostSchema>;

type CostRow = Selectable<Database['cost_entry']>;
type CostTarget = Pick<CostRow, 'scope_kind' | 'source_bucket_id' | 'placement_ref_id' | 'campaign_id' | 'drop_key'>;

const ListQuerySchema = ProgramQuerySchema.extend({ status: z.enum(['active', 'superseded', 'all']).default('active') });

export function createCostHandlers(injected?: RouteDeps) {
  return {
    collection: {
      GET: route<RouteDeps, unknown>(injected, async (request, deps) => {
        const actor = await authenticate(request, deps);
        const query = readQuery(request, ListQuerySchema);
        const programId = await authorizeProgram(deps, actor, READ_ROLES, query.program_id);
        const rows = await withTenantTx(deps.db, actor.orgId, (trx) =>
          trx
            .selectFrom('cost_entry')
            .selectAll()
            .where('org_id', '=', actor.orgId)
            .where('program_id', '=', programId)
            .$if(query.status !== 'all', (qb) => qb.where('status', '=', query.status as CostRow['status']))
            .orderBy('period_start')
            .orderBy('created_at')
            .orderBy('id')
            .execute(),
        );
        return json({ items: rows.map(toDto) });
      }),

      POST: route<RouteDeps, unknown>(injected, async (request, deps) => {
        const actor = await authenticate(request, deps);
        const input = await readBody(request, CreateCostSchema);
        await authorizeProgram(deps, actor, WRITE_ROLES, input.program_id);
        assertScope(input);
        const result = await withTenantTx(deps.db, actor.orgId, (trx) => createEntry(trx, actor, input));
        return json(result, 201);
      }),
    },

    item: {
      GET: route(injected, async (request, deps, params) => {
        const actor = await authenticate(request, deps);
        await authorizeRow(deps, actor, READ_ROLES, 'cost_entry', params.id);
        const row = await withTenantTx(deps.db, actor.orgId, (trx) =>
          trx.selectFrom('cost_entry').selectAll().where('org_id', '=', actor.orgId).where('id', '=', parseId(params.id)).executeTakeFirstOrThrow(notFound),
        );
        return json(toDto(row));
      }),

      /** Withdraws an entry without a replacement. The row stays as history. */
      DELETE: route(injected, async (request, deps, params) => {
        const actor = await authenticate(request, deps);
        await authorizeRow(deps, actor, WRITE_ROLES, 'cost_entry', params.id);
        await withTenantTx(deps.db, actor.orgId, async (trx) => {
          const superseded = await trx
            .updateTable('cost_entry')
            .set({ status: 'superseded' })
            .where('org_id', '=', actor.orgId)
            .where('id', '=', parseId(params.id))
            .where('status', '=', 'active')
            .returningAll()
            .execute();
          await auditSuperseded(trx, actor, superseded, null);
        });
        return noContent();
      }),
    },
  };
}

function assertScope(input: CreateCost): void {
  const targets = { source_bucket: input.source_bucket_id, placement_ref: input.placement_ref_id, campaign: input.campaign_id };
  for (const [kind, id] of Object.entries(targets)) {
    if ((kind === input.scope_kind) !== (id !== null)) {
      throw unprocessable('scope_target_mismatch', 'Name exactly the one item that this kind of cost belongs to.');
    }
  }
  if (input.scope_kind === 'shared_overhead' && input.drop_key === null) {
    throw unprocessable('drop_key_required', 'Shared overhead needs a drop key.');
  }
  if (input.period_end < input.period_start) throw unprocessable('invalid_period', 'The end must not be before the start.');
}

async function createEntry(trx: TenantTx, actor: Actor, input: CreateCost) {
  const program = await trx
    .selectFrom('program')
    .select(['currency', 'default_labor_rate_cents'])
    .where('org_id', '=', actor.orgId)
    .where('id', '=', input.program_id)
    .executeTakeFirstOrThrow(notFound);
  if (input.currency !== undefined && input.currency !== program.currency) {
    throw unprocessable('currency_mismatch', 'Costs must use the currency of their program.');
  }
  const { labor_rate_cents: rate = program.default_labor_rate_cents, ...columns } = input;
  if (input.labor_minutes > 0 && rate === null) {
    // Pricing unpaid minutes at zero would present a guess as a measurement (V3 §1).
    throw unprocessable('labor_rate_required', 'This program has no labor rate. Enter a rate or leave the labor out.');
  }

  const id = uuidv7();
  // V3 §5.4: supersede first. The partial unique index allows one active row per target, period and kind,
  // and the foreign key on superseded_by_id waits until commit for the row below.
  const superseded = await supersede(trx, actor.orgId, id, input);
  await auditSuperseded(trx, actor, superseded, id);
  const entry = await trx
    .insertInto('cost_entry')
    .values({ ...columns, org_id: actor.orgId, id, currency: program.currency, labor_rate_cents_snapshot: input.labor_minutes > 0 ? rate : null })
    .returningAll()
    .executeTakeFirstOrThrow();
  return {
    entry: toDto(entry),
    superseded_ids: superseded.map((row) => row.id),
    subset_period_warning: input.entry_kind === 'actual' && (await overlapsCostInForce(trx, actor.orgId, id, input)),
  };
}

/** The previous entry of the same kind and period, and for an actual also every preset that it covers. */
function supersede(trx: TenantTx, orgId: string, newId: string, input: CreateCost): Promise<CostRow[]> {
  return trx
    .updateTable('cost_entry')
    .set({ status: 'superseded', superseded_by_id: newId })
    .where('org_id', '=', orgId)
    .where('program_id', '=', input.program_id)
    .where('status', '=', 'active')
    .where(sameTarget(input))
    .where((eb) => {
      const samePeriod = eb.and([
        eb('entry_kind', '=', input.entry_kind),
        eb('period_start', '=', input.period_start),
        eb('period_end', '=', input.period_end),
      ]);
      if (input.entry_kind === 'preset') return samePeriod;
      const coveredPreset = eb.and([
        eb('entry_kind', '=', 'preset'),
        eb('period_start', '>=', input.period_start),
        eb('period_end', '<=', input.period_end),
      ]);
      return eb.or([samePeriod, coveredPreset]);
    })
    .returningAll()
    .execute();
}

const sameTarget = (target: CostTarget) => sql<boolean>`
  scope_kind = ${target.scope_kind}
  and source_bucket_id is not distinct from ${target.source_bucket_id}::uuid
  and placement_ref_id is not distinct from ${target.placement_ref_id}::uuid
  and campaign_id is not distinct from ${target.campaign_id}::uuid
  and drop_key is not distinct from ${target.drop_key}::text`;

/**
 * True when an earlier cost for some of the same days stays in force next to the new actual: any entry of
 * the same item, or a preset of a placement's bucket that the actual covers only in part.
 */
async function overlapsCostInForce(trx: TenantTx, orgId: string, newId: string, input: CreateCost): Promise<boolean> {
  const row = await trx
    .selectFrom('cost_entry')
    .select('id')
    .where('org_id', '=', orgId)
    .where('program_id', '=', input.program_id)
    .where('status', '=', 'active')
    .where('id', '<>', newId)
    .where('period_start', '<=', input.period_end)
    .where('period_end', '>=', input.period_start)
    .where((eb) => {
      if (input.placement_ref_id === null) return sameTarget(input);
      const bucket = eb
        .selectFrom('placement_ref')
        .select('source_bucket_id')
        .where('org_id', '=', orgId)
        .where('id', '=', input.placement_ref_id);
      const partOfBucketPreset = eb.and([
        eb('entry_kind', '=', 'preset'),
        eb('source_bucket_id', '=', bucket),
        sql<boolean>`drop_key is not distinct from ${input.drop_key}::text`,
        eb.or([eb('period_start', '<', input.period_start), eb('period_end', '>', input.period_end)]),
      ]);
      return eb.or([sameTarget(input), partOfBucketPreset]);
    })
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}

async function auditSuperseded(trx: TenantTx, actor: Actor, rows: readonly CostRow[], replacementId: string | null): Promise<void> {
  for (const row of rows) {
    await writeAudit(trx, actor, {
      action: 'cost.superseded',
      target_type: 'cost_entry',
      target_id: row.id,
      metadata: {
        superseded_by_id: replacementId,
        program_id: row.program_id,
        scope_kind: row.scope_kind,
        entry_kind: row.entry_kind,
        period_start: row.period_start,
        period_end: row.period_end,
      },
    });
  }
}

const toDto = ({ org_id: _orgId, created_at, ...row }: CostRow) => ({ ...row, created_at: created_at.toISOString() });
