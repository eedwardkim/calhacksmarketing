import { reminderAssignedDedupeKey } from '@waggle/contracts/ingest';
import { claimDedupe } from '../dedupe';
import { EventRejection } from '../errors';
import { insertEvent } from '../stored-event';
import { lockSubjects, requireSubject, subjectKeyOf } from '../subjects';
import { assertStorableKey } from './keys';
import type { EventHandler } from './types';

export const handleReminderAssigned: EventHandler<'reminder.assigned'> = async (trx, scope, event) => {
  const { payload } = event;
  const occurredAt = event.occurred_at;
  if (!scope.manifest.supports_origin_reminders) throw new EventRejection('capability_disabled');
  assertStorableKey(payload.campaign_key);
  if (payload.template_key) assertStorableKey(payload.template_key);

  const subjectKey = subjectKeyOf(payload);
  await lockSubjects(trx, scope.orgId, [subjectKey]);
  const subject = await requireSubject(trx, scope, subjectKey);
  // Keyed by run, person and campaign rather than by event, so a repeated run cannot assign a person twice.
  const key = reminderAssignedDedupeKey({
    connectorId: scope.connectorId, runId: payload.run_id, ledgerHash: subject.ledgerHash, campaignKey: payload.campaign_key,
  });
  const subjectIdHash = subject.optedOut ? null : subject.ledgerHash;
  if (!(await claimDedupe(trx, { orgId: scope.orgId, key, occurredAt, subjectIdHash }))) return 'duplicate';

  await insertEvent(trx, {
    orgId: scope.orgId,
    programId: scope.program.id,
    connectorId: scope.connectorId,
    eventId: event.event_id,
    eventType: event.event_type,
    occurredAt,
    provenance: event.provenance,
    subjectId: subject.optedOut ? null : subject.id,
    payload: { campaign_key: payload.campaign_key, run_id: payload.run_id, arm: payload.arm, template_key: payload.template_key ?? null },
  });
  return 'accepted';
};
