import { CREDIT_TOTAL_MICROS, SMALL_SAMPLE_SUPPRESS_N } from '@waggle/contracts/constants';
import type { CanonicalAggregateRow, CostBreakdown, CostEntry, SealedInput, SealedRollupPayload } from '@waggle/contracts/domain';
import { type AttributionView, INGEST_PROVENANCES, type IngestProvenance, type Provenance } from '@waggle/contracts/enums';
import type { ProvenanceFirewallPort } from '@waggle/contracts/ports';
import type { TenantTx } from '@waggle/db';
import { applySuppression, collectSealedInputs, computeCostTotals } from '@waggle/metrics';
import { sql } from 'kysely';
import { v7 as uuidv7 } from 'uuid';
import { isSealable } from './provenance-firewall';

// What remains of a cycle after its raw data has expired (V3 §5.4). It holds aggregates only, and none that
// describes a small group: nobody can go back and hide a number in a permanent record.

export interface CycleSealScope {
  orgId: string;
  programId: string;
}

export interface SealedCycle {
  id: string;
  payload: SealedRollupPayload;
  /** Cost figures that had to be left out, because an entry behind them may not be kept forever. */
  omittedCosts: number;
}

/**
 * Seals the program's current numbers. The caller holds the lock of lockAttributionProgram and has just
 * recomputed the attribution in the same transaction, so credits and conversions belong together.
 */
export async function sealCycle(trx: TenantTx, firewall: ProvenanceFirewallPort, { orgId, programId }: CycleSealScope): Promise<SealedCycle> {
  const scope: CycleSealScope = { orgId, programId };
  const buckets = await trx
    .selectFrom('source_bucket').select(['id', 'key']).where('org_id', '=', orgId).where('program_id', '=', programId).orderBy('key').execute();
  const costs = await sealableCosts(trx, scope, buckets);
  const payload = firewall.buildSealedRollup([
    ...(await attributionInputs(trx, firewall, scope, buckets)),
    ...(await clickInputs(trx, scope)),
    ...costs.inputs,
  ]);

  const id = uuidv7();
  await trx
    .insertInto('rollup_sealed')
    .values({
      org_id: orgId, id, program_id: programId, sealed_at: sql<Date>`now()`,
      checksum_sha256: payload.checksum_sha256, payload_json: JSON.stringify(payload), provenance: payload.provenance,
    })
    .execute();
  await trx.updateTable('program').set({ sealed_at: sql<Date>`now()` }).where('org_id', '=', orgId).where('id', '=', programId).execute();
  return { id, payload, omittedCosts: costs.omitted };
}

interface Bucket {
  id: string;
  key: string;
}

// --- Conversions by stage, view and source

interface CreditRow {
  stage_key: string;
  view: AttributionView;
  /** A bucket's key, or the kind of a residual. Bucket keys can never be the name of one (V3 §2.2). */
  source: string;
  micros: number;
  subjects: number;
}

async function attributionInputs(trx: TenantTx, firewall: ProvenanceFirewallPort, { orgId, programId }: CycleSealScope, buckets: readonly Bucket[]): Promise<SealedInput[]> {
  const run = await trx
    .selectFrom('program as p')
    .innerJoin('attribution_run as r', (join) => join.onRef('r.org_id', '=', 'p.org_id').onRef('r.id', '=', 'p.active_attribution_run_id'))
    .select(['r.id', 'r.window_days', 'r.model_version', 'p.decision_blindness_enabled'])
    .where('p.org_id', '=', orgId)
    .where('p.id', '=', programId)
    .executeTakeFirstOrThrow();
  // Stages of a blind review stay out of every aggregate, so they stay out of this one too.
  const isShown = sql`s.is_funnel_eligible and not (s.is_decision_blind and ${run.decision_blindness_enabled}::boolean)`;
  const { rows: credits } = await sql<CreditRow>`
    select s.key as stage_key, a.view, coalesce(b.key, a.credit_kind) as source,
      sum(a.credit_micros)::bigint as micros, count(distinct c.subject_id)::int as subjects
    from attribution_credit a
    join conversion c on c.org_id = a.org_id and c.id = a.conversion_id
    join program_stage s on s.org_id = c.org_id and s.id = c.stage_id
    left join source_bucket b on b.org_id = a.org_id and b.id = a.source_bucket_id
    where a.org_id = ${orgId} and a.run_id = ${run.id} and ${isShown}
    group by 1, 2, 3
  `.execute(trx);
  const { rows: totals } = await sql<{ stage_key: string; conversions: number; subjects: number }>`
    select s.key as stage_key, count(*)::int as conversions, count(distinct c.subject_id)::int as subjects
    from conversion c join program_stage s on s.org_id = c.org_id and s.id = c.stage_id
    where c.org_id = ${orgId} and c.program_id = ${programId} and c.current_state = 'active' and ${isShown}
    group by 1
  `.execute(trx);

  const provenance = await conversionProvenance(trx, { orgId, programId });
  const sources = [...buckets.map((bucket) => bucket.key), 'unregistered_utm', 'relay_origin_unknown', 'unattributed'];
  const views = [...new Set(credits.map((credit) => credit.view))].sort();
  const inputs = totals.flatMap((total) =>
    views.flatMap((view) => {
      const rowOf = (row_key: string, conversions: number, sample_n: number): CanonicalAggregateRow => ({
        row_key, label: row_key, sample_n, metrics: { conversions }, provenance,
      });
      const table = applySuppression({
        dimension: 'source',
        metric_keys: ['conversions'],
        rows: sources.map((source) => {
          const credit = credits.find((row) => row.stage_key === total.stage_key && row.view === view && row.source === source);
          return rowOf(source, (credit?.micros ?? 0) / CREDIT_TOTAL_MICROS, credit?.subjects ?? 0);
        }),
        total: rowOf('total', total.conversions, total.subjects),
      }, SMALL_SAMPLE_SUPPRESS_N);
      // The total is sealed as one more row, after it had its part in deciding what to hide.
      const rows = table.total ? [...table.rows, table.total] : table.rows;
      return collectSealedInputs({ program_id: programId, table: { ...table, rows }, assertNoLinkedinTaint: firewall.assertNoLinkedinTaint })
        .map((input) => ({ ...input, dimensions: { ...input.dimensions, stage: total.stage_key, view } }));
    }),
  );
  const window: SealedInput = {
    program_id: programId, metric_key: 'attribution_window_days', dimensions: { model_version: run.model_version }, value: run.window_days, provenance: 'first_party',
  };
  return [window, ...inputs];
}

/** From the events themselves. A connection's own statement only stands in where they have expired. */
async function conversionProvenance(trx: TenantTx, { orgId, programId }: CycleSealScope): Promise<Provenance[]> {
  const events = await trx
    .selectFrom('event').select('provenance').distinct()
    .where('org_id', '=', orgId).where('program_id', '=', programId).where('event_type', 'in', ['stage.entered', 'touch.bound', 'arrival']).execute();
  if (events.length > 0) return events.map((event) => event.provenance);
  const { rows } = await sql<{ provenance: Provenance }>`
    select distinct capability_manifest_json ->> 'data_provenance_class' as provenance from connection
    where org_id = ${orgId} and program_id = ${programId} and capability_manifest_json ->> 'data_provenance_class' = any(${[...INGEST_PROVENANCES]}::text[])
  `.execute(trx);
  return rows.length > 0 ? rows.map((row) => row.provenance) : ['client_supplied'];
}

// --- Clicks

const CLICK_COUNTERS = ['edge_clicks', 'origin_arrivals', 'carry_hits', 'shared_touches', 'unknown_ref_hits'] as const;

/** One value per origin and provenance: neither origins nor classes are added up (V3 §3.4). */
async function clickInputs(trx: TenantTx, { orgId, programId }: CycleSealScope): Promise<SealedInput[]> {
  const rows = await trx
    .selectFrom('rollup_daily as r')
    .leftJoin('source_bucket as b', (join) => join.onRef('b.org_id', '=', 'r.org_id').onRef('b.id', '=', 'r.source_bucket_id'))
    .select(['b.key as source', 'r.click_origin', 'r.provenance'])
    .select(CLICK_COUNTERS.map((counter) => sql<number>`sum(${sql.ref(`r.${counter}`)})::bigint`.as(counter)))
    .where('r.org_id', '=', orgId)
    .where('r.program_id', '=', programId)
    .where('r.provenance', 'in', [...INGEST_PROVENANCES])
    .groupBy(['b.key', 'r.click_origin', 'r.provenance'])
    .execute();
  return rows.flatMap((row) =>
    CLICK_COUNTERS.filter((counter) => row[counter] > 0).map((counter) => ({
      program_id: programId,
      metric_key: counter,
      dimensions: { source: row.source, click_origin: row.click_origin, provenance: row.provenance },
      value: row[counter],
      provenance: row.provenance,
    })),
  );
}

// --- Costs

const COST_VALUES = ['cash_cents', 'labor_cents', 'in_kind_cents', 'loaded_cents'] as const;

/**
 * Always through the metrics package: a preset that an actual has replaced is still marked active, and a
 * plain sum would count both (V3 §5.4). A scope without costs is sealed as null and never as zero.
 */
async function sealableCosts(trx: TenantTx, { orgId, programId }: CycleSealScope, buckets: readonly Bucket[]): Promise<{ inputs: SealedInput[]; omitted: number }> {
  const entries = (await trx
    .selectFrom('cost_entry')
    .select([
      'id', 'org_id', 'program_id', 'scope_kind', 'source_bucket_id', 'placement_ref_id', 'campaign_id', 'drop_key', 'period_start',
      'period_end', 'entry_kind', 'allocation_mode', 'replaces_preset', 'cash_cents', 'labor_minutes', 'labor_rate_cents_snapshot',
      'in_kind_cents', 'loaded_cents', 'currency', 'status', 'superseded_by_id', 'provenance',
    ])
    .where('org_id', '=', orgId)
    .where('program_id', '=', programId)
    .where('status', '=', 'active')
    .orderBy('id')
    .execute()) as CostEntry[]; // cost_entry_scope_target pairs scope_kind and id the way the union type does
  const placements = await trx
    .selectFrom('placement_ref').select(['id', 'source_bucket_id']).where('org_id', '=', orgId).where('program_id', '=', programId).execute();
  const placementsOf = (bucketId: string) => placements.filter((placement) => placement.source_bucket_id === bucketId).map((placement) => placement.id);

  const totals = computeCostTotals({
    program_id: programId,
    period_start: entries.map((entry) => entry.period_start).sort()[0] ?? '1970-01-01',
    period_end: entries.map((entry) => entry.period_end).sort().at(-1) ?? '1970-01-01',
    entries,
    buckets: buckets.map(({ id }) => ({ source_bucket_id: id, child_placement_ref_ids: placementsOf(id) })),
  });
  const inBucket = (id: string) => {
    const children = new Set<string | null>(placementsOf(id));
    return entries.filter((entry) => entry.source_bucket_id === id || (entry.scope_kind === 'placement_ref' && children.has(entry.placement_ref_id)));
  };
  const channel = entries.filter((entry) => entry.scope_kind === 'source_bucket' || entry.scope_kind === 'placement_ref');
  const ofKind = (kind: CostEntry['scope_kind']) => entries.filter((entry) => entry.scope_kind === kind);

  const figures: { scope: string; source: string | null; cost: CostBreakdown | undefined; from: readonly CostEntry[] }[] = [
    ...buckets.map(({ id, key }) => ({ scope: 'source_bucket', source: key, cost: totals.buckets.get(id), from: inBucket(id) })),
    { scope: 'channel_total', source: null, cost: totals.channel_total, from: channel },
    { scope: 'shared_overhead', source: null, cost: totals.shared_overhead, from: ofKind('shared_overhead') },
    { scope: 'campaigns', source: null, cost: totals.campaigns, from: ofKind('campaign') },
    { scope: 'program_total', source: null, cost: totals.program_total, from: entries },
  ];
  let omitted = 0;
  const inputs = figures.flatMap(({ scope, source, cost, from }): SealedInput[] => {
    if (!cost) return [];
    if (!from.every((entry) => isSealable(entry.provenance))) {
      omitted += 1;
      return [];
    }
    const provenance = leastDirect(from.map((entry) => entry.provenance).filter(isSealable));
    const dimensions = { scope, source, status: cost.status, currency: cost.currency, partial: String(cost.partial_cost || cost.actual_partial) };
    return COST_VALUES.map((metric_key) => ({ program_id: programId, metric_key, dimensions, value: cost[metric_key], provenance }));
  });
  return { inputs, omitted };
}

/** An uncosted figure is the observation that nobody entered a cost. */
function leastDirect(provenances: readonly IngestProvenance[]): IngestProvenance {
  return (['client_supplied', 'origin_measured', 'edge_measured', 'first_party'] as const).find((candidate) => provenances.includes(candidate)) ?? 'client_supplied';
}
