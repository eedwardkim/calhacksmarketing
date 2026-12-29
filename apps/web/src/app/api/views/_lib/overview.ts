import { evaluateModelSensitivity } from '@waggle/attribution';
import { ATTRIBUTION_WINDOW_DAYS_DEFAULT, CREDIT_TOTAL_MICROS, SMALL_SAMPLE_SUPPRESS_N } from '@waggle/contracts/constants';
import type { CanonicalAggregateRow, OverviewReconciliation, ReconciliationResult } from '@waggle/contracts/domain';
import { type AttributionSummaryRow, type OverviewDto, OverviewDtoSchema } from '@waggle/contracts/dtos';
import { PROVENANCES, type Provenance } from '@waggle/contracts/enums';
import type { TenantTx } from '@waggle/db';
import { addDays, applySuppression, computeCostTotals, reconcileStages, summarizeClicks, zonedDayStart } from '@waggle/metrics';
import { sql } from 'kysely';
import { buildFunnel } from './funnel';
import { type BucketRow, costPeriod, loadBuckets, loadClicks, loadCosts, loadPlacementRows, loadProgramContext, type ProgramContext } from './program';

type View = 'first_touch' | 'last_touch';

interface CreditSummaryRow {
  view: View;
  credit_kind: AttributionSummaryRow['credit_kind'];
  source_bucket_id: string | null;
  micros: number;
  subjects: number;
  mixed_integrity: boolean;
}

interface StageCount {
  stage_id: string;
  conversions: number;
  subjects: number;
}

/**
 * The Overview is an aggregate that gets shared, so unlike Links it hides small groups (V3 §6). The
 * goal's count is the total of the attribution table. Where that total has to be hidden, it is hidden
 * everywhere on the page.
 */
export async function loadOverview(trx: TenantTx, orgId: string, programId: string, goalKey: string | undefined): Promise<OverviewDto> {
  const context = await loadProgramContext(trx, orgId, programId, goalKey);
  const { goal, run, stages, conversionProvenance } = context;
  const buckets = await loadBuckets(trx, context);
  const placements = await loadPlacementRows(trx, context);
  const clicks = await loadClicks(trx, context);
  const costs = await loadCosts(trx, context);
  const stageCounts = await loadStageCounts(trx, context);
  const attribution = buildAttribution(buckets, run ? await loadCreditSummary(trx, context) : null, conversionProvenance);

  const countOf = (stageId: string): number | null => {
    const found = stageCounts.find((count) => count.stage_id === stageId);
    if (!found || found.subjects < SMALL_SAMPLE_SUPPRESS_N) return null;
    return stageId === goal?.id && attribution.totalHidden ? null : found.conversions;
  };
  const goalConversions = goal && countOf(goal.id);
  const { edge_clicks, origin_arrivals, click_origin_mode, carry_hits } = summarizeClicks(clicks);
  const clickProvenance = new Set(clicks.flatMap((click) => click.provenance));

  return OverviewDtoSchema.parse({
    program_id: programId,
    generated_at: new Date().toISOString(),
    timezone: context.program.timezone,
    currency: context.program.currency,
    window_days: run?.windowDays ?? ATTRIBUTION_WINDOW_DAYS_DEFAULT,
    goal_stage_key: goal?.key ?? null,
    headline: headline(goal?.label ?? null, goalConversions),
    now: {
      edge_clicks,
      origin_arrivals,
      click_origin_mode,
      carry_hits,
      goal_conversions: goalConversions,
      last_event_at: await loadLastEvent(trx, context),
      provenance: PROVENANCES.filter((provenance) => clickProvenance.has(provenance) || conversionProvenance.includes(provenance)),
    },
    funnel: buildFunnel(stages, (stage) => countOf(stage.id), conversionProvenance),
    attribution: attribution.rows,
    cost: computeCostTotals({
      program_id: programId,
      ...costPeriod(costs),
      entries: costs,
      buckets: buckets.map(({ id }) => ({
        source_bucket_id: id,
        child_placement_ref_ids: placements.filter((placement) => placement.source_bucket_id === id).map((placement) => placement.id),
      })),
    }).program_total,
    data_health: {
      reconciliation: await loadReconciliation(trx, context),
      unknown_new_refs: clicks.reduce((sum, click) => sum + click.unknown_ref_hits, 0),
      // Neither is visible to the web role: the snapshot is built per request and the check runs in the worker.
      registry_snapshot_age_s: null,
      default_partition_rows: null,
      platform_data_expires_at: await loadPlatformExpiry(trx, context),
    },
  });
}

export function headline(goalLabel: string | null, conversions: number | null): string {
  if (goalLabel === null) return 'Choose a primary goal to follow its progress.';
  if (conversions === null) return `${goalLabel}: not shown yet, because the group is too small.`;
  return `${goalLabel}: ${conversions.toLocaleString('en-US')} so far.`;
}

// --- Attribution

const RESIDUALS = [
  ['unregistered_utm', 'Unregistered link'],
  ['relay_origin_unknown', 'Site origin unknown'],
  ['unattributed', 'Unattributed'],
] as const;

/**
 * First and last touch side by side, in the buckets' own order: neither is the canonical ranking. Each
 * view is suppressed as its own table, because the two never add up to anything together.
 */
export function buildAttribution(
  buckets: readonly BucketRow[],
  credits: readonly CreditSummaryRow[] | null,
  provenance: Provenance[],
): { rows: AttributionSummaryRow[]; totalHidden: boolean } {
  const identities = [
    ...buckets.map((bucket) => ({ key: bucket.id, credit_kind: 'attributed' as const, source_bucket_id: bucket.id, label: bucket.name })),
    ...RESIDUALS.map(([credit_kind, label]) => ({ key: credit_kind, credit_kind, source_bucket_id: null, label })),
  ];
  if (credits === null) {
    const empty = { first_touch_credit_micros: null, last_touch_credit_micros: null, mixed_integrity: false, model_sensitive: false };
    return { rows: identities.map(({ key: _key, ...row }) => ({ ...row, ...empty, provenance })), totalHidden: false };
  }
  const keyOf = (credit: CreditSummaryRow) => credit.source_bucket_id ?? credit.credit_kind;

  const suppress = (view: View) => {
    const aggregate = (row_key: string, label: string, micros: number, subjects: number): CanonicalAggregateRow => ({
      row_key, label, sample_n: subjects, metrics: { credit_micros: micros }, provenance,
    });
    const rows = identities.map((row) => {
      const credit = credits.find((candidate) => candidate.view === view && keyOf(candidate) === row.key);
      return aggregate(row.key, row.label, credit?.micros ?? 0, credit?.subjects ?? 0);
    });
    // Subjects with repeat conversions can appear in several rows, so this may exceed the distinct count.
    const sum = (of: (row: CanonicalAggregateRow) => number) => rows.reduce((total, row) => total + of(row), 0);
    const total = aggregate('total', 'Total', sum((row) => row.metrics.credit_micros ?? 0), sum((row) => row.sample_n));
    const table = applySuppression({ dimension: 'source_bucket', metric_keys: ['credit_micros'], rows, total }, SMALL_SAMPLE_SUPPRESS_N);
    return {
      micros: new Map(table.rows.map((row) => [row.row_key, row.metrics.credit_micros ?? null])),
      totalHidden: table.total?.suppressed === true,
    };
  };

  const first = suppress('first_touch');
  const last = suppress('last_touch');
  // Only from numbers that are shown: a flag computed from a hidden one would give part of it away.
  const visible = identities.flatMap(({ key }) => {
    const f = first.micros.get(key) ?? null;
    const l = last.micros.get(key) ?? null;
    return f === null || l === null ? [] : [{ key, first_touch: f / CREDIT_TOTAL_MICROS, last_touch: l / CREDIT_TOTAL_MICROS }];
  });
  const sensitive = evaluateModelSensitivity(visible);
  const mixed = new Set(credits.filter((credit) => credit.mixed_integrity).map(keyOf));
  return {
    rows: identities.map(({ key, ...row }) => ({
      ...row,
      first_touch_credit_micros: first.micros.get(key) ?? null,
      last_touch_credit_micros: last.micros.get(key) ?? null,
      mixed_integrity: sensitive.has(key) && mixed.has(key),
      model_sensitive: sensitive.get(key) ?? false,
      provenance,
    })),
    totalHidden: first.totalHidden || last.totalHidden,
  };
}

async function loadCreditSummary(trx: TenantTx, { orgId, run, goal }: ProgramContext): Promise<CreditSummaryRow[] | null> {
  if (!run || !goal) return null;
  const { rows } = await sql<CreditSummaryRow>`
    select a.view, a.credit_kind, a.source_bucket_id, sum(a.credit_micros)::bigint as micros,
      count(distinct c.subject_id)::int as subjects, bool_or(a.mixed_integrity) as mixed_integrity
    from attribution_credit a
    join conversion c on c.org_id = a.org_id and c.id = a.conversion_id
    where a.org_id = ${orgId} and a.run_id = ${run.id} and a.view in ('first_touch', 'last_touch') and c.stage_id = ${goal.id}
    group by 1, 2, 3
  `.execute(trx);
  return rows;
}

// --- Counts and data health

async function loadStageCounts(trx: TenantTx, { orgId, program }: ProgramContext): Promise<StageCount[]> {
  const { rows } = await sql<StageCount>`
    select stage_id, count(*)::int as conversions, count(distinct subject_id)::int as subjects
    from conversion where org_id = ${orgId} and program_id = ${program.id} and current_state = 'active'
    group by stage_id
  `.execute(trx);
  return rows;
}

/**
 * Compares the origin's latest daily totals with what arrived here, and reports the worst stage (V3 §6).
 * A small group keeps its status, so that lost data still shows, but none of its numbers.
 */
async function loadReconciliation(trx: TenantTx, { orgId, program, stages }: ProgramContext): Promise<OverviewReconciliation> {
  const totals = await trx
    .selectFrom('origin_daily_total')
    .select(['day', 'stage_counts_json'])
    .where('org_id', '=', orgId)
    .where('program_id', '=', program.id)
    .where('day', '=', (eb) =>
      eb.selectFrom('origin_daily_total').select((inner) => inner.fn.max('day').as('day')).where('org_id', '=', orgId).where('program_id', '=', program.id),
    )
    .execute();
  const day = totals[0]?.day;
  const dayEnd = day === undefined ? null : zonedDayStart(addDays(day, 1), program.timezone);
  const { rows: core } = await sql<{ stage_id: string; active: number; subjects: number }>`
    select stage_id, count(*)::int as active, count(distinct subject_id)::int as subjects from conversion
    where org_id = ${orgId} and program_id = ${program.id} and current_state = 'active'
      and (${dayEnd}::timestamptz is null or entered_at < ${dayEnd}::timestamptz)
    group by stage_id
  `.execute(trx);

  const { worst } = reconcileStages(
    stages.map((stage) => {
      const reported = totals.flatMap((total) => activeCount(total.stage_counts_json, stage.key) ?? []);
      return {
        stage_key: stage.key,
        origin_active: reported.length > 0 ? reported.reduce((sum, active) => sum + active, 0) : null,
        core_active: core.find((row) => row.stage_id === stage.id)?.active ?? 0,
      };
    }),
  );
  const result: ReconciliationResult = worst?.result ?? { status: 'unavailable', origin_active: null, core_active: 0, delta_pct: null };
  const worstStage = stages.find((stage) => stage.key === worst?.stage_key);
  const subjects = core.find((row) => row.stage_id === worstStage?.id)?.subjects ?? 0;
  if (subjects < SMALL_SAMPLE_SUPPRESS_N || (result.origin_active !== null && result.origin_active < SMALL_SAMPLE_SUPPRESS_N)) {
    return { status: result.status, suppressed: true, reason: 'small_sample', origin_active: null, core_active: null, delta_pct: null };
  }
  return { ...result, suppressed: false };
}

function activeCount(stageCounts: unknown, stageKey: string): number | null {
  const counts = (stageCounts as Record<string, { active?: unknown } | undefined> | null)?.[stageKey];
  return typeof counts?.active === 'number' ? counts.active : null;
}

async function loadLastEvent(trx: TenantTx, { orgId, program }: ProgramContext): Promise<string | null> {
  const row = await trx
    .selectFrom('event')
    .select((eb) => eb.fn.max('occurred_at').as('at'))
    .where('org_id', '=', orgId)
    .where('program_id', '=', program.id)
    .executeTakeFirst();
  return row?.at?.toISOString() ?? null;
}

/** When the first piece of provider-restricted data shown for this program has to be gone (V3 §5.4). */
async function loadPlatformExpiry(trx: TenantTx, { orgId, program }: ProgramContext): Promise<string | null> {
  const { rows } = await sql<{ at: Date | null }>`
    with connections as (
      select id from connection where org_id = ${orgId} and (program_id = ${program.id} or program_id is null))
    select min(delete_by) as at from (
      select delete_by from rollup_daily where org_id = ${orgId} and program_id = ${program.id} and provenance = 'linkedin_api'
      union all
      select delete_by from insight where org_id = ${orgId} and program_id = ${program.id} and provenance = 'linkedin_api'
      union all
      select delete_by from metric_snapshot
      where org_id = ${orgId} and connection_id in (select id from connections) and provenance = 'linkedin_api'
      union all
      select delete_by from external_object
      where org_id = ${orgId} and connection_id in (select id from connections) and provenance = 'linkedin_api'
    ) restricted where delete_by > now()
  `.execute(trx);
  return rows[0]?.at?.toISOString() ?? null;
}
