import { ATTRIBUTION_WINDOW_DAYS_ALLOWED, ATTRIBUTION_WINDOW_DAYS_DEFAULT } from '@waggle/contracts/constants';
import type { CostEntry } from '@waggle/contracts/domain';
import { INGEST_PROVENANCES, type Provenance } from '@waggle/contracts/enums';
import type { Database, TenantTx } from '@waggle/db';
import { type Selectable, sql } from 'kysely';
import { notFound, unprocessable } from '../../programs/_shared/http';

export type StageRow = Selectable<Database['program_stage']>;

export interface ProgramContext {
  orgId: string;
  program: { id: string; timezone: string; currency: string };
  /** Funnel stages in order, without those hidden from this program's blind review. */
  stages: StageRow[];
  goal: StageRow | null;
  /** The first funnel stage ahead of the goal: what the Started column counts. */
  started: StageRow | null;
  /** The committed run that every credit is read from, or null before the first one. */
  run: { id: string; windowDays: (typeof ATTRIBUTION_WINDOW_DAYS_ALLOWED)[number] } | null;
  /** How this program's conversions were measured. */
  conversionProvenance: Provenance[];
}

export async function loadProgramContext(trx: TenantTx, orgId: string, programId: string, goalKey: string | undefined): Promise<ProgramContext> {
  const program = await trx
    .selectFrom('program as p')
    .leftJoin('attribution_run as r', (join) => join.onRef('r.org_id', '=', 'p.org_id').onRef('r.id', '=', 'p.active_attribution_run_id'))
    .select(['p.id', 'p.timezone', 'p.currency', 'p.decision_blindness_enabled', 'r.id as run_id', 'r.window_days'])
    .where('p.org_id', '=', orgId)
    .where('p.id', '=', programId)
    .executeTakeFirstOrThrow(notFound);
  const stages = await trx
    .selectFrom('program_stage')
    .selectAll()
    .where('org_id', '=', orgId)
    .where('program_id', '=', programId)
    .where('is_funnel_eligible', '=', true) // only these ever receive credit
    .$if(program.decision_blindness_enabled, (qb) => qb.where('is_decision_blind', '=', false))
    .orderBy('position')
    .orderBy('key')
    .execute();

  const goal = goalKey === undefined ? stages.find((stage) => stage.is_primary_goal) : stages.find((stage) => stage.key === goalKey);
  if (goalKey !== undefined && !goal) throw unprocessable('unknown_goal', 'This program has no such goal.');
  const [first] = stages;

  const connections = await trx
    .selectFrom('connection')
    .select(sql<string | null>`capability_manifest_json ->> 'data_provenance_class'`.as('provenance'))
    .distinct()
    .where('org_id', '=', orgId)
    .where((eb) => eb.or([eb('program_id', '=', programId), eb('program_id', 'is', null)])) // one without a program serves them all
    .where('status', '=', 'active')
    .execute();
  const measured = INGEST_PROVENANCES.filter((provenance) => connections.some((connection) => connection.provenance === provenance));

  return {
    orgId,
    program: { id: program.id, timezone: program.timezone, currency: program.currency },
    stages,
    goal: goal ?? null,
    started: goal && first && first.id !== goal.id ? first : null,
    run: program.run_id === null ? null : { id: program.run_id, windowDays: windowDaysOf(program.window_days) },
    conversionProvenance: measured.length > 0 ? measured : ['first_party'],
  };
}

function windowDaysOf(value: number | null) {
  return ATTRIBUTION_WINDOW_DAYS_ALLOWED.find((allowed) => allowed === value) ?? ATTRIBUTION_WINDOW_DAYS_DEFAULT;
}

export interface RunStatus {
  /** The run knows what was stored by then, and nothing later. */
  asOf: string;
  /** A new run would work with other conversions or touches than this one did. */
  isStale: boolean;
}

/**
 * Tells how current the active run is, because clicks, costs and stage counts next to its credits are live.
 * Read it ahead of the credits: a run that commits in between then makes them look too old, never too new.
 *
 * Every conversion a run saw has one last-touch credit, so the two sets are compared directly. That also finds
 * one that was withdrawn since. A touch leaves no such trace, and no column says when it was stored. Its UUIDv7
 * does: ids above the run's own were created after the run had started. Hidden stages never count, so that the
 * answer gives nothing about them away.
 */
export async function loadRunStatus(trx: TenantTx, { orgId, program, run, stages }: ProgramContext): Promise<RunStatus | null> {
  if (!run) return null;
  const stageIds = stages.map((stage) => stage.id);
  const { rows } = await sql<{ as_of: Date; is_stale: boolean }>`
    select r.ingestion_watermark as as_of,
      exists (
        select from conversion c
        left join attribution_credit a on a.org_id = c.org_id and a.run_id = r.id and a.conversion_id = c.id and a.view = 'last_touch'
        where c.org_id = r.org_id and c.program_id = r.program_id and c.stage_id = any(${stageIds}::uuid[])
          and (c.current_state = 'active') <> (a.id is not null)
      ) or exists (
        select from touch t
        join conversion c on c.org_id = t.org_id and c.program_id = t.program_id and c.subject_id = t.subject_id
        where t.org_id = r.org_id and t.program_id = r.program_id and t.id > r.id
          and c.stage_id = any(${stageIds}::uuid[]) and c.current_state = 'active'
          and t.arrived_at between c.entered_at - make_interval(hours => r.window_days * 24) and c.entered_at
      ) as is_stale
    from attribution_run r
    where r.org_id = ${orgId} and r.program_id = ${program.id} and r.id = ${run.id}
  `.execute(trx);
  const [status] = rows;
  return status ? { asOf: status.as_of.toISOString(), isStale: status.is_stale } : null;
}

export interface ClickRow {
  source_bucket_id: string | null;
  placement_ref_id: string | null;
  click_origin: 'edge_redirect' | 'origin_arrival' | 'none';
  edge_clicks: number;
  origin_arrivals: number;
  carry_hits: number;
  shared_touches: number;
  unknown_ref_hits: number;
  provenance: Provenance[];
}

const sumOf = (column: string) => sql<number>`sum(${sql.ref(column)})::bigint`;

export function loadClicks(trx: TenantTx, { orgId, program }: ProgramContext): Promise<ClickRow[]> {
  return trx
    .selectFrom('rollup_daily')
    .select([
      'source_bucket_id', 'placement_ref_id', 'click_origin',
      sumOf('edge_clicks').as('edge_clicks'),
      sumOf('origin_arrivals').as('origin_arrivals'),
      sumOf('carry_hits').as('carry_hits'),
      sumOf('shared_touches').as('shared_touches'),
      sumOf('unknown_ref_hits').as('unknown_ref_hits'),
      sql<Provenance[]>`array_agg(distinct provenance)`.as('provenance'),
    ])
    .where('org_id', '=', orgId)
    .where('program_id', '=', program.id)
    // Platform data past its limit must not be shown while it waits for the purge.
    .where((eb) => eb.or([eb('delete_by', 'is', null), eb('delete_by', '>', sql<Date>`now()`)]))
    .groupBy(['source_bucket_id', 'placement_ref_id', 'click_origin'])
    .execute();
}

export async function loadCosts(trx: TenantTx, { orgId, program }: ProgramContext): Promise<CostEntry[]> {
  const rows = await trx
    .selectFrom('cost_entry')
    .select([
      'id', 'org_id', 'program_id', 'scope_kind', 'source_bucket_id', 'placement_ref_id', 'campaign_id', 'drop_key', 'period_start',
      'period_end', 'entry_kind', 'allocation_mode', 'replaces_preset', 'cash_cents', 'labor_minutes', 'labor_rate_cents_snapshot',
      'in_kind_cents', 'loaded_cents', 'currency', 'status', 'superseded_by_id', 'provenance',
    ])
    .where('org_id', '=', orgId)
    .where('program_id', '=', program.id)
    .where('status', '=', 'active')
    .orderBy('id')
    .execute();
  // cost_entry_scope_target guarantees the pairing of scope_kind and id that the union type expresses.
  return rows as CostEntry[];
}

/** The views cover the whole program, so the period is whatever its cost entries span. */
export function costPeriod(entries: readonly CostEntry[]): { period_start: string; period_end: string } {
  const starts = entries.map((entry) => entry.period_start).sort();
  const ends = entries.map((entry) => entry.period_end).sort();
  return { period_start: starts[0] ?? '1970-01-01', period_end: ends.at(-1) ?? '1970-01-01' };
}

export interface BucketRow {
  id: string;
  name: string;
  channel_group: string;
  is_nurture_default: boolean;
}

export function loadBuckets(trx: TenantTx, { orgId, program }: ProgramContext): Promise<BucketRow[]> {
  return trx
    .selectFrom('source_bucket')
    .select(['id', 'name', 'channel_group', 'is_nurture_default'])
    .where('org_id', '=', orgId)
    .where('program_id', '=', program.id)
    .orderBy('sort_order')
    .orderBy('key')
    .execute();
}

export interface PlacementRow {
  id: string;
  source_bucket_id: string;
  label: string;
  ref_code: string;
  published_form: 'wrapped' | 'direct' | 'both';
  is_nurture: boolean;
  is_universal_default: boolean;
  status: 'active' | 'retired';
}

export function loadPlacementRows(trx: TenantTx, { orgId, program }: ProgramContext): Promise<PlacementRow[]> {
  return trx
    .selectFrom('placement_ref')
    .select(['id', 'source_bucket_id', 'label', 'ref_code', 'published_form', 'is_nurture', 'is_universal_default', 'status'])
    .where('org_id', '=', orgId)
    .where('program_id', '=', program.id)
    .orderBy('is_universal_default', 'desc')
    .orderBy('label')
    .orderBy('id')
    .execute();
}

export interface CreditRow {
  stage_id: string;
  view: 'first_touch' | 'last_touch';
  credit_kind: 'attributed' | 'unattributed' | 'unregistered_utm' | 'relay_origin_unknown';
  source_bucket_id: string | null;
  placement_ref_id: string | null;
  click_origin: ClickRow['click_origin'];
  utm_source: string | null;
  utm_medium: string | null;
  conversions: number;
}

/** Whole conversions: both views give all of a conversion's credit to a single touch. */
export async function loadCredits(trx: TenantTx, { orgId, run }: ProgramContext, stageIds: readonly string[]): Promise<CreditRow[]> {
  if (!run || stageIds.length === 0) return [];
  const { rows } = await sql<CreditRow>`
    select c.stage_id, a.view, a.credit_kind, a.source_bucket_id, a.placement_ref_id,
      coalesce(t.click_origin, 'none') as click_origin, -- an opt-out may have deleted the touch
      case when a.credit_kind = 'unregistered_utm' then t.utm_json ->> 'source' end as utm_source,
      case when a.credit_kind = 'unregistered_utm' then t.utm_json ->> 'medium' end as utm_medium,
      count(*)::int as conversions
    from attribution_credit a
    join conversion c on c.org_id = a.org_id and c.id = a.conversion_id
    left join touch t on t.org_id = a.org_id and t.id = a.touch_id
    where a.org_id = ${orgId} and a.run_id = ${run.id} and a.view in ('first_touch', 'last_touch')
      and c.stage_id = any(${stageIds}::uuid[])
    group by 1, 2, 3, 4, 5, 6, 7, 8
  `.execute(trx);
  return rows;
}
