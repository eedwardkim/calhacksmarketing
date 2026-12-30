import { ATTRIBUTION_MODEL_VERSION, type AttributionPlacementSnapshot, toAttributionTouch } from '@waggle/attribution';
import { ATTRIBUTION_WINDOW_DAYS_ALLOWED, ATTRIBUTION_WINDOW_DAYS_DEFAULT } from '@waggle/contracts/constants';
import type { AttributionConversion, AttributionTouch } from '@waggle/contracts/domain';
import { ATTRIBUTION_VIEWS } from '@waggle/contracts/enums';
import type { AttributionEnginePort, RateLimitPort } from '@waggle/contracts/ports';
import { type TenantTx, withTenantTx, writeAttributionRun } from '@waggle/db';
import { sql } from 'kysely';
import { v7 as uuidv7 } from 'uuid';
import { z } from 'zod';
import { getWebEnv } from '../../../../../lib/env';
import { ApiError } from '../../../../../lib/errors';
import { authenticate, authorizeProgram, parseId, WRITE_ROLES } from '../../_shared/access';
import { conflict, json, notFound, readBody, route, type RouteDeps } from '../../_shared/http';

const CreateRunSchema = z.strictObject({
  window_days: z.literal([...ATTRIBUTION_WINDOW_DAYS_ALLOWED]).default(ATTRIBUTION_WINDOW_DAYS_DEFAULT),
});

/** A run reads and rewrites a whole program, so one program gets only a few per minute. */
const RUN_LIMIT = 6;
const RUN_WINDOW_S = 60;

export interface AttributionRunDeps extends RouteDeps {
  attribution: AttributionEnginePort;
  rateLimit: RateLimitPort;
  /** The commit to store with the run. Injected dependencies never fall back to the process environment. */
  codeSha?: string;
}

export function createAttributionRunHandlers(injected?: AttributionRunDeps) {
  return {
    POST: route(injected, async (request, deps, params) => {
      const actor = await authenticate(request, deps);
      const programId = await authorizeProgram(deps, actor, WRITE_ROLES, parseId(params.id));
      const { window_days: windowDays } = await readBody(request, CreateRunSchema);
      const { orgId } = actor;
      // Only a release image knows its commit (V3 §9.5).
      const codeSha = (injected ? injected.codeSha : getWebEnv().GIT_SHA) ?? 'unknown';

      const { allowed, retryAfterSec } = await deps.rateLimit.consume(orgId, `attribution.run:${programId}`, RUN_LIMIT, RUN_WINDOW_S);
      if (!allowed) throw new ApiError(429, 'rate_limited', 'Too many requests. Try again shortly.', { 'Retry-After': String(retryAfterSec) });

      const run = await withTenantTx(deps.db, orgId, async (trx) => {
        // Before any read: see lockAttributionProgram for what goes wrong the other way round.
        await tryLockAttributionProgram(trx, orgId, programId);
        const program = await trx
          .selectFrom('program')
          .select(['sealed_at', sql<Date>`clock_timestamp()`.as('read_at')])
          .where('org_id', '=', orgId)
          .where('id', '=', programId)
          .executeTakeFirstOrThrow(notFound);
        if (program.sealed_at) throw conflict('program_sealed', 'This cycle is sealed, so its attribution no longer changes.');

        const runId = uuidv7();
        const conversions = await readConversions(trx, orgId, programId);
        const credits = deps.attribution.computeRunCredits({
          org_id: orgId,
          program_id: programId,
          run_id: runId,
          window_days: windowDays,
          integrity_filter: 'all',
          views: ATTRIBUTION_VIEWS,
          conversions,
          touches: await readTouches(trx, orgId, programId),
        });
        await writeAttributionRun(trx, {
          orgId,
          programId,
          runId,
          modelVersion: ATTRIBUTION_MODEL_VERSION,
          codeSha,
          windowDays,
          ingestionWatermark: program.read_at,
          startedAt: program.read_at,
          credits,
        });
        return { attribution_run_id: runId, window_days: windowDays, conversion_count: conversions.length };
      });
      return json(run, 201);
    }),
  };
}

/**
 * The lock of lockAttributionProgram, under the same key, but without the wait: a request that queued here would
 * hold a connection of the small web pool until the other run ends. The worker keeps waiting for its turn.
 */
async function tryLockAttributionProgram(trx: TenantTx, orgId: string, programId: string): Promise<void> {
  const lockKey = `${orgId.toLowerCase()}:${programId.toLowerCase()}`;
  const { rows } = await sql<{ locked: boolean }>`
    select pg_try_advisory_xact_lock(hashtextextended(${lockKey}::text, 0)) as locked
  `.execute(trx);
  if (!rows[0]?.locked) {
    throw conflict('attribution_run_in_progress', 'An attribution run is already in progress for this program. Try again shortly.');
  }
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
