import { ATTRIBUTION_MODEL_VERSION, type AttributionPlacementSnapshot, toAttributionTouch } from '@waggle/attribution';
import { ATTRIBUTION_WINDOW_DAYS_ALLOWED, ATTRIBUTION_WINDOW_DAYS_DEFAULT } from '@waggle/contracts/constants';
import type { AttributionConversion, AttributionTouch } from '@waggle/contracts/domain';
import { ATTRIBUTION_VIEWS } from '@waggle/contracts/enums';
import { type TenantTx, writeAttributionRun } from '@waggle/db';
import { sql } from 'kysely';
import { v7 as uuidv7 } from 'uuid';
import type { WorkerDeps } from './container';

/**
 * Computes and stores a new active run (V3 §6), with the window of the one it replaces. The same reads as
 * POST /api/programs/[id]/attribution-runs, which lives in the web app and cannot be imported from here.
 *
 * The caller has taken lockAttributionProgram in this transaction and has checked that the program is not sealed.
 */
export async function recomputeAttribution(trx: TenantTx, { env, attribution }: Pick<WorkerDeps, 'env' | 'attribution'>, orgId: string, programId: string): Promise<string> {
  const { read_at: readAt, window_days: current } = await trx
    .selectFrom('program as p')
    .leftJoin('attribution_run as r', (join) => join.onRef('r.org_id', '=', 'p.org_id').onRef('r.id', '=', 'p.active_attribution_run_id'))
    .select(['r.window_days', sql<Date>`clock_timestamp()`.as('read_at')])
    .where('p.org_id', '=', orgId)
    .where('p.id', '=', programId)
    .executeTakeFirstOrThrow();
  const windowDays = ATTRIBUTION_WINDOW_DAYS_ALLOWED.find((allowed) => allowed === current) ?? ATTRIBUTION_WINDOW_DAYS_DEFAULT;

  const runId = uuidv7();
  const credits = attribution.computeRunCredits({
    org_id: orgId,
    program_id: programId,
    run_id: runId,
    window_days: windowDays,
    integrity_filter: 'all',
    views: ATTRIBUTION_VIEWS,
    conversions: await readConversions(trx, orgId, programId),
    touches: await readTouches(trx, orgId, programId),
  });
  await writeAttributionRun(trx, {
    orgId, programId, runId, modelVersion: ATTRIBUTION_MODEL_VERSION, codeSha: env.GIT_SHA ?? 'unknown', windowDays,
    ingestionWatermark: readAt, startedAt: readAt, credits,
  });
  return runId;
}

/** Full microseconds: a Date would round a touch right after a conversion back onto it. */
const isoMicros = (column: string) => sql<string>`to_char(${sql.ref(column)} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

function readConversions(trx: TenantTx, orgId: string, programId: string): Promise<AttributionConversion[]> {
  return trx
    .selectFrom('conversion as c')
    .innerJoin('program_stage as s', (join) => join.onRef('s.org_id', '=', 'c.org_id').onRef('s.id', '=', 'c.stage_id'))
    .select(['c.id', 'c.subject_id', 'c.stage_id', isoMicros('c.entered_at').as('entered_at'), 'c.current_state', 's.is_funnel_eligible'])
    .where('c.org_id', '=', orgId)
    .where('c.program_id', '=', programId)
    .where('c.current_state', '=', 'active')
    .where('s.is_funnel_eligible', '=', true)
    .orderBy('c.id')
    .execute();
}

/** Bucket and campaign come from the link version that was live at the click, so a later edit moves no past credit. */
async function readTouches(trx: TenantTx, orgId: string, programId: string): Promise<AttributionTouch[]> {
  const rows = await trx
    .selectFrom('touch as t')
    .leftJoin('placement_ref as p', (join) => join.onRef('p.org_id', '=', 't.org_id').onRef('p.id', '=', 't.placement_ref_id'))
    .leftJoin('link_version as v', (join) => join.onRef('v.org_id', '=', 't.org_id').onRef('v.id', '=', 't.link_version_id'))
    .leftJoin('placement_ref as pp', (join) => join.onRef('pp.org_id', '=', 't.org_id').onRef('pp.id', '=', 't.parent_placement_ref_id'))
    .leftJoin('link_version as pv', (join) => join.onRef('pv.org_id', '=', 't.org_id').onRef('pv.id', '=', 't.parent_link_version_id'))
    .select([
      't.id', 't.subject_id', 't.touch_type', 't.touch_class', 't.placement_ref_id', 't.ref_integrity', 't.mixed_integrity',
      't.registry_status', 't.is_nurture', isoMicros('t.arrived_at').as('arrived_at'),
      'p.source_bucket_id as p_bucket', 'p.campaign_id as p_campaign',
      'v.id as v_id', 'v.source_bucket_id as v_bucket', 'v.campaign_id as v_campaign',
      't.parent_placement_ref_id', 'pp.source_bucket_id as pp_bucket', 'pp.campaign_id as pp_campaign',
      'pv.id as pv_id', 'pv.source_bucket_id as pv_bucket', 'pv.campaign_id as pv_campaign',
    ])
    .where('t.org_id', '=', orgId)
    .where('t.program_id', '=', programId)
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom('conversion as c')
          .select('c.id')
          .where('c.org_id', '=', orgId)
          .where('c.program_id', '=', programId)
          .whereRef('c.subject_id', '=', 't.subject_id'),
      ),
    )
    .execute();
  return rows.map((row) =>
    toAttributionTouch({
      id: row.id,
      subject_id: row.subject_id,
      touch_type: row.touch_type,
      touch_class: row.touch_class,
      placement_ref_id: row.placement_ref_id,
      ref_integrity: row.ref_integrity,
      mixed_integrity: row.mixed_integrity,
      registry_status: row.registry_status,
      is_nurture: row.is_nurture,
      arrived_at: row.arrived_at,
      clicked: row.v_id
        ? snapshot(row.placement_ref_id, row.v_bucket, row.v_campaign)
        : snapshot(row.placement_ref_id, row.p_bucket, row.p_campaign),
      parent: row.pv_id
        ? snapshot(row.parent_placement_ref_id, row.pv_bucket, row.pv_campaign)
        : snapshot(row.parent_placement_ref_id, row.pp_bucket, row.pp_campaign),
    }),
  );
}

function snapshot(placementId: string | null, bucketId: string | null, campaignId: string | null): AttributionPlacementSnapshot | null {
  return placementId === null || bucketId === null ? null : { placement_ref_id: placementId, source_bucket_id: bucketId, campaign_id: campaignId };
}
