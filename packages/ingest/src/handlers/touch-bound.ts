import { carryDedupeKey, isNonEmptyUtm, touchBoundDedupeKey } from '@waggle/contracts/ingest';
import { claimDedupe } from '../dedupe';
import { EventRejection } from '../errors';
import { resolveRef } from '../refs';
import { incrementRollup } from '../rollups';
import { insertEvent } from '../stored-event';
import { linkReferrer, lockSubjects, referrerKeyOf, requireSubject, subjectKeyOf } from '../subjects';
import { isAfterWithSkew, recordTouch } from '../touches';
import { assertClickId, storableRef, storedRefCode } from './arrival';
import type { EventHandler } from './types';

export const handleTouchBound: EventHandler<'touch.bound'> = async (trx, scope, event) => {
  const { payload } = event;
  const occurredAt = event.occurred_at;
  if (!scope.manifest.supports_multi_touch) throw new EventRejection('capability_disabled');
  if (isAfterWithSkew(payload.arrived_at, occurredAt)) throw new EventRejection('invalid_timestamp');

  const resolved = payload.ref === null ? null : await resolveRef(trx, scope, payload.ref, { occurredAt, arrivedAt: payload.arrived_at });
  if (resolved !== null && !resolved.ok) throw new EventRejection(resolved.reason);
  const ref = resolved?.ref ?? null;
  if (ref !== null) assertClickId(ref, payload.click_id);

  const subjectKey = subjectKeyOf(payload);
  const referrerKey = referrerKeyOf(subjectKey, payload.referrer_subject_id);
  await lockSubjects(trx, scope.orgId, [subjectKey, referrerKey]);
  const subject = await requireSubject(trx, scope, subjectKey);
  if (subject.optedOut) throw new EventRejection('opted_out_subject');
  const key = touchBoundDedupeKey({ connectorId: scope.connectorId, eventId: event.event_id });
  if (!(await claimDedupe(trx, { orgId: scope.orgId, key, occurredAt, subjectIdHash: subject.ledgerHash }))) return 'duplicate';

  const referrer = await linkReferrer(trx, scope, subject, referrerKey);
  const utm = isNonEmptyUtm(payload.utm) ? payload.utm : null;
  const { facts, outcome } = await recordTouch(trx, scope, {
    subject,
    ref,
    utm,
    via: ref === null ? null : payload.via,
    hasReferrer: referrer !== null,
    arrivedAt: payload.arrived_at,
    occurredAt,
    carriedBy: payload.carried_by,
    // For a relay the origin may name either placement, so there is nothing to compare.
    ...(payload.via ? {} : { claimedNurture: payload.is_nurture }),
  });

  if (outcome === 'duplicate_touch') return 'duplicate';
  if (outcome === 'duplicate_click') {
    // Case (b) of V3 §3.4: the same subject came back with a click it already holds.
    if (facts.placement !== null && facts.clickId !== null && ref !== null) {
      const marker = carryDedupeKey({ placementRefId: facts.placement.id, refCode: ref.ref7, clickId: facts.clickId, occurredAt });
      if (await claimDedupe(trx, { orgId: scope.orgId, key: marker, occurredAt, subjectIdHash: null })) {
        await incrementRollup(
          trx,
          { orgId: scope.orgId, program: scope.program, placement: facts.placement, occurredAt, clickOrigin: 'none', provenance: 'first_party' },
          ['carry_hits'],
        );
      }
    }
    return 'duplicate';
  }

  const refCode = ref === null ? null : await storedRefCode(trx, scope, ref, occurredAt);
  await insertEvent(trx, {
    orgId: scope.orgId,
    programId: scope.program.id,
    connectorId: scope.connectorId,
    eventId: event.event_id,
    eventType: event.event_type,
    occurredAt,
    provenance: event.provenance,
    subjectId: subject.id,
    refCode,
    clickId: ref?.clickId ?? null,
    refIntegrity: ref?.integrity ?? 'utm_only',
    registryStatus: facts.registryStatus,
    linkVersionId: facts.linkVersionId,
    payload: {
      ref: ref !== null && refCode === ref.ref7 ? ref.ref : refCode,
      click_id: ref?.clickId ?? null,
      via: storableRef(payload.via),
      utm,
      arrived_at: payload.arrived_at,
      carried_by: payload.carried_by,
      touch_type: facts.touchType,
      touch_class: outcome,
      is_nurture: facts.isNurture,
      mixed_integrity: facts.mixedIntegrity,
    },
  });
  return 'accepted';
};
