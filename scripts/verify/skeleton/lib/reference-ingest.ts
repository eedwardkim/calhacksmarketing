import { bucketMonth, type EdgeBatchItem, edgeArrivalDedupeKey, type EventEnvelope, isNonEmptyUtm, stageEnteredDedupeKey } from '@waggle/contracts/dtos';
import type { ReasonCode } from '@waggle/contracts/enums';
import type { Database, TenantTx } from '@waggle/db';
import { withTenantTx } from '@waggle/db';
import { type Kysely, sql } from 'kysely';
import { v7 as uuidv7 } from 'uuid';

// The smallest writers that exercise the B0 schema the way V3 §4 and §5.4 prescribe. They run as app_web
// inside withTenantTx. L4's IngestPipelinePort replaces them; nothing outside this directory imports them.

async function claimDedupe(trx: TenantTx, orgId: string, occurredAt: string, key: { source_namespace: string; dedupe_key: string }): Promise<boolean> {
  const result = await trx
    .insertInto('event_dedupe')
    .values({ org_id: orgId, bucket_month: bucketMonth(occurredAt), ...key, expires_at: new Date(Date.parse(occurredAt) + 400 * 86_400_000) })
    .onConflict((oc) => oc.doNothing())
    .executeTakeFirst();
  return result.numInsertedOrUpdatedRows === 1n;
}

/** Edge queue delivery is at least once, so a redelivered item must change nothing. */
export async function recordEdgeClick(db: Kysely<Database>, item: EdgeBatchItem): Promise<'accepted' | 'duplicate' | 'unknown_ref'> {
  if (item.org_id === null || item.program_id === null) {
    await db
      .insertInto('edge_unknown_ref_daily')
      .values({ host_id: item.host_id, day: item.occurred_at.slice(0, 10), hit_count: 1 })
      .onConflict((oc) => oc.columns(['host_id', 'day']).doUpdateSet({ hit_count: sql`edge_unknown_ref_daily.hit_count + 1`, updated_at: sql`now()` }))
      .execute();
    return 'unknown_ref';
  }
  const { org_id, program_id } = item;
  return withTenantTx(db, org_id, async (trx) => {
    const key = edgeArrivalDedupeKey({ placementRefId: item.placement_ref_id, clickId: item.click_id, eventId: item.event_id });
    if (!(await claimDedupe(trx, org_id, item.occurred_at, key))) return 'duplicate';
    await trx.insertInto('event').values({
      org_id, id: uuidv7(), occurred_at: item.occurred_at, event_id: item.event_id, event_type: 'arrival', schema_version: 1, program_id,
      click_origin: item.click_origin, traffic_class: item.traffic_class, device_class: item.device_class, ref_code: item.ref_code, click_id: item.click_id,
      ref_integrity: item.ref_integrity, registry_status: item.registry_status, payload_json: { is_nurture: item.is_nurture }, provenance: 'edge_measured',
    }).execute();
    await sql`
      insert into rollup_daily (id, org_id, program_id, day, source_bucket_id, placement_ref_id, campaign_id, click_origin, provenance, edge_clicks)
      select ${uuidv7()}, p.org_id, p.program_id, (${item.occurred_at}::timestamptz at time zone g.timezone)::date, p.source_bucket_id, p.id, p.campaign_id, 'edge_redirect', 'edge_measured', 1
      from placement_ref p join program g on g.org_id = p.org_id and g.id = p.program_id
      where p.id = ${item.placement_ref_id}
      on conflict on constraint uq_rollup_daily_key do update set edge_clicks = rollup_daily.edge_clicks + 1
    `.execute(trx);
    return 'accepted';
  });
}

const TRANSITIONS: Record<string, { from: string[]; to: 'active' | 'withdrawn' | 'declined' | 'deferred' | 'reversed'; reversible: boolean }> = {
  withdrawn: { from: ['active'], to: 'withdrawn', reversible: true },
  resubmitted: { from: ['withdrawn', 'deferred', 'declined'], to: 'active', reversible: false },
  declined: { from: ['active'], to: 'declined', reversible: true },
  deferred: { from: ['active'], to: 'deferred', reversible: false },
  reversed: { from: ['active'], to: 'reversed', reversible: true },
};

export interface StageContext { orgId: string; programId: string; connectorId: string }

/** stage.entered with its state machine, plus the touch synthesized from inline_ref. */
export async function recordStageEvent(db: Kysely<Database>, context: StageContext, event: EventEnvelope): Promise<ReasonCode> {
  if (event.event_type !== 'stage.entered') return 'unknown_event_type';
  const { orgId, programId, connectorId } = context;
  const { payload } = event;
  return withTenantTx(db, orgId, async (trx) => {
    const stage = await trx.selectFrom('program_stage').selectAll().where('program_id', '=', programId).where('key', '=', payload.stage_key).executeTakeFirst();
    if (!stage) return 'unknown_stage_key';
    if (stage.is_repeatable && !payload.instance_key) return 'missing_instance_key';
    const instanceKey = payload.instance_key ?? 'default';

    const subject = await trx
      .insertInto('subject')
      .values({ org_id: orgId, id: uuidv7(), identity_namespace: payload.identity_namespace, external_subject_id: payload.external_subject_id, hmac_key_version: 1, first_seen_program_id: programId })
      .onConflict((oc) => oc.columns(['org_id', 'identity_namespace', 'external_subject_id']).doUpdateSet({ identity_namespace: payload.identity_namespace }))
      .returning('id')
      .executeTakeFirstOrThrow();
    const existing = await trx.selectFrom('conversion').select(['id', 'current_state']).where('subject_id', '=', subject.id).where('stage_id', '=', stage.id).where('instance_key', '=', instanceKey).forUpdate().executeTakeFirst();

    if (payload.state_action === 'entered') {
      if (existing) return existing.current_state === 'active' ? 'duplicate_event' : 'invalid_state_action';
      if (!(await claimDedupe(trx, orgId, event.occurred_at, stageEnteredDedupeKey({ connectorId, eventId: event.event_id })))) return 'duplicate_event';
      await trx.insertInto('conversion').values({ org_id: orgId, id: uuidv7(), program_id: programId, subject_id: subject.id, stage_id: stage.id, instance_key: instanceKey, entered_at: event.occurred_at, current_state: 'active' }).execute();
    } else {
      const transition = TRANSITIONS[payload.state_action];
      if (!existing || !transition?.from.includes(existing.current_state) || (transition.reversible && !stage.is_reversible)) return 'invalid_state_action';
      if (!(await claimDedupe(trx, orgId, event.occurred_at, stageEnteredDedupeKey({ connectorId, eventId: event.event_id })))) return 'duplicate_event';
      await trx.updateTable('conversion').set({ current_state: transition.to }).where('id', '=', existing.id).execute();
    }

    const inline = payload.inline_ref;
    if (inline) {
      const placement = inline.ref === null ? undefined : await trx.selectFrom('placement_ref').select(['id', 'is_nurture']).where('ref_code', '=', inline.ref).where('program_id', '=', programId).executeTakeFirst();
      const isUtmOnly = inline.ref === null && isNonEmptyUtm(inline.utm);
      if (placement || isUtmOnly) {
        await trx.insertInto('touch').values({
          org_id: orgId, id: uuidv7(), program_id: programId, subject_id: subject.id, placement_ref_id: placement?.id ?? null,
          touch_type: isUtmOnly ? 'utm_only' : 'click', touch_class: 'click', click_origin: 'none', carried_by: 'inline_conversion',
          ref_integrity: isUtmOnly ? 'utm_only' : 'registry_bare', registry_status: isUtmOnly ? 'unverified' : 'verified', is_nurture: placement?.is_nurture ?? false,
          utm_json: inline.utm ? { ...inline.utm } : null, arrived_at: inline.arrived_at ?? event.occurred_at, bound_at: event.occurred_at,
        }).execute();
      }
    }
    return 'ok';
  });
}
