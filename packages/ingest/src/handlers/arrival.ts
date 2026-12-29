import type { RefIntegrity, TrafficClass } from '@waggle/contracts/enums';
import { type ArrivalPayload, carryDedupeKey, isNonEmptyUtm, originArrivalDedupeKey } from '@waggle/contracts/ingest';
import type { TenantTx } from '@waggle/db';
import { claimDedupe } from '../dedupe';
import { EventRejection } from '../errors';
import { admitUnknownRef, disagreesOnNurture, type ResolvedRef, resolveRef } from '../refs';
import { incrementRollup, type RollupCounter } from '../rollups';
import type { BatchScope } from '../scope';
import { insertEvent } from '../stored-event';
import type { EventHandler } from './types';

export const handleArrival: EventHandler<'arrival'> = async (trx, scope, event) => {
  const { payload } = event;
  const occurredAt = event.occurred_at;
  if (!scope.manifest.supports_arrival_logging) throw new EventRejection('capability_disabled');
  // Edge clicks are measured by the edge and arrive through its own endpoint only.
  if (payload.click_origin !== 'origin_arrival') throw new EventRejection('invalid_click_origin');

  const ref = payload.ref === null ? null : await resolveArrivalRef(trx, scope, payload.ref, payload.click_id, occurredAt);
  const clickId = ref?.clickId ?? null;
  if (payload.carry && (ref === null || clickId === null)) throw new EventRejection('invalid_schema');
  if (ref !== null && disagreesOnNurture(ref, payload.is_nurture)) scope.warnings.add('nurture_mismatch');
  const refCode = ref === null ? null : await storedRefCode(trx, scope, ref, occurredAt);

  const placementRefId = ref?.placement?.id ?? null;
  const key =
    payload.carry && ref !== null && clickId !== null
      ? carryDedupeKey({ placementRefId, refCode: ref.ref7, clickId, occurredAt })
      : originArrivalDedupeKey({ connectorId: scope.connectorId, clickId, eventId: event.event_id });
  if (!(await claimDedupe(trx, { orgId: scope.orgId, key, occurredAt, subjectIdHash: null }))) return 'duplicate';

  const utm = isNonEmptyUtm(payload.utm) ? payload.utm : null;
  const refIntegrity: RefIntegrity | null = ref?.integrity ?? (utm === null ? null : 'utm_only');
  const registryStatus = ref?.placement ? 'verified' : 'unverified';
  await insertEvent(trx, {
    orgId: scope.orgId,
    programId: scope.program.id,
    connectorId: scope.connectorId,
    eventId: event.event_id,
    eventType: event.event_type,
    occurredAt,
    provenance: event.provenance,
    clickOrigin: payload.click_origin,
    carry: payload.carry,
    trafficClass: payload.traffic_class,
    deviceClass: payload.device_class,
    refCode,
    clickId,
    refIntegrity,
    registryStatus,
    linkVersionId: ref?.linkVersionId ?? null,
    payload: {
      ref: ref !== null && refCode === ref.ref7 ? ref.ref : refCode,
      via: storableRef(payload.via),
      is_nurture: ref?.isNurture ?? false,
      utm,
    },
  });
  await incrementRollup(
    trx,
    {
      orgId: scope.orgId,
      program: scope.program,
      placement: ref?.placement ?? null,
      occurredAt,
      clickOrigin: 'origin_arrival',
      provenance: event.provenance,
    },
    countersOf(payload, ref, utm !== null),
  );
  return 'accepted';
};

function countersOf(payload: ArrivalPayload, ref: ResolvedRef | null, hasUtm: boolean): RollupCounter[] {
  if (payload.carry) return ['carry_hits'];
  // Without a ref and a UTM there was no tracked link, so there is nothing to count as a link click.
  if (!isCountedTraffic(payload.traffic_class) || (ref === null && !hasUtm)) return [];
  return ref !== null && ref.placement === null ? ['origin_arrivals', 'unknown_ref_hits'] : ['origin_arrivals'];
}

/** Bots, link previews and prefetches stay visible in `event` but are not clicks. */
export function isCountedTraffic(trafficClass: TrafficClass): boolean {
  return trafficClass === 'human' || trafficClass === 'unknown';
}

async function resolveArrivalRef(trx: TenantTx, scope: BatchScope, raw: string, claimedClickId: string | null, occurredAt: string): Promise<ResolvedRef> {
  const resolved = await resolveRef(trx, scope, raw, { occurredAt, arrivedAt: occurredAt });
  if (!resolved.ok) throw new EventRejection(resolved.reason);
  assertClickId(resolved.ref, claimedClickId);
  return resolved.ref;
}

/** The signed click id is the only one that counts. A claim next to a bare ref proves nothing and is ignored. */
export function assertClickId(ref: ResolvedRef, claimed: string | null): void {
  if (ref.clickId !== null && claimed !== null && claimed !== ref.clickId) throw new EventRejection('invalid_schema');
}

/** ref7 of the click, or the shared overflow code for the flood of made-up bare refs. */
export async function storedRefCode(trx: TenantTx, scope: BatchScope, ref: ResolvedRef, occurredAt: string): Promise<string> {
  if (ref.placement !== null) return ref.ref7;
  scope.warnings.add('unknown_ref');
  if (ref.clickId !== null) return ref.ref7;
  const refCode = await admitUnknownRef(trx, scope, ref.ref7, occurredAt);
  if (refCode !== ref.ref7) scope.warnings.add('unknown_ref_overflow');
  return refCode;
}

/** `via` is stored for diagnosis only when it looks like a ref. Anything else is arbitrary visitor text. */
export function storableRef(via: string | null | undefined): string | null {
  return via && /^[0-9A-Za-z]{7}(?:\.[0-9A-Z]{36})?$/.test(via) ? via : null;
}
