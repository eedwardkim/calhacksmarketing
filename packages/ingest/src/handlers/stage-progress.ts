import { stageProgressDedupeKey } from '@waggle/contracts/ingest';
import { assertKnownSections, lockConversion, updateConversion } from '../conversions';
import { claimDedupe } from '../dedupe';
import { EventRejection } from '../errors';
import { insertEvent } from '../stored-event';
import { lockSubjects, requireSubject, subjectKeyOf } from '../subjects';
import { isAfterWithSkew } from '../touches';
import type { EventHandler } from './types';

export const handleStageProgress: EventHandler<'stage.progress'> = async (trx, scope, event) => {
  const { payload } = event;
  const occurredAt = event.occurred_at;
  if (!scope.manifest.supports_stage_progress) throw new EventRejection('capability_disabled');
  const stage = scope.stages.get(payload.stage_key);
  if (!stage) throw new EventRejection('unknown_stage_key');
  if (stage.isRepeatable) throw new EventRejection('invalid_schema');
  if (!stage.supportsSectionProgress) throw new EventRejection('capability_disabled');
  const progress = {
    completedSectionKeys: payload.completed_section_keys,
    currentSectionKey: payload.current_section_key,
    lastActiveAt: payload.last_active_at,
  };
  assertKnownSections(stage, progress);
  if (isAfterWithSkew(payload.last_active_at, scope.receivedAt.toISOString())) throw new EventRejection('future_timestamp');

  const subjectKey = subjectKeyOf(payload);
  await lockSubjects(trx, scope.orgId, [subjectKey]);
  const subject = await requireSubject(trx, scope, subjectKey);
  const key = stageProgressDedupeKey({ connectorId: scope.connectorId, eventId: event.event_id });
  const subjectIdHash = subject.optedOut ? null : subject.ledgerHash;
  if (!(await claimDedupe(trx, { orgId: scope.orgId, key, occurredAt, subjectIdHash }))) return 'duplicate';

  const conversion = await lockConversion(trx, {
    orgId: scope.orgId, programId: scope.program.id, subjectId: subject.id, stageId: stage.id, instanceKey: 'default',
  });
  if (!conversion) throw new EventRejection('invalid_state_action');
  await updateConversion(trx, scope.orgId, conversion, stage, progress);

  await insertEvent(trx, {
    orgId: scope.orgId,
    programId: scope.program.id,
    connectorId: scope.connectorId,
    eventId: event.event_id,
    eventType: event.event_type,
    occurredAt,
    provenance: event.provenance,
    subjectId: subject.optedOut ? null : subject.id,
    payload: {
      stage_key: payload.stage_key,
      completed_section_keys: payload.completed_section_keys,
      ...(payload.current_section_key === undefined ? {} : { current_section_key: payload.current_section_key }),
      last_active_at: payload.last_active_at,
    },
  });
  return 'accepted';
};
