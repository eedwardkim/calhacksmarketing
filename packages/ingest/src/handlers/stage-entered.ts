import { type InlineRef, isNonEmptyUtm, stageEnteredDedupeKey, type StageEnteredPayload } from '@waggle/contracts/ingest';
import { hasControlChar } from '@waggle/contracts/primitives';
import type { TenantTx } from '@waggle/db';
import { type ConversionKey, insertConversion, lockConversion, nextState, type ProgressInput, assertKnownSections, updateConversion } from '../conversions';
import { claimDedupe } from '../dedupe';
import { EventRejection } from '../errors';
import { resolveRef } from '../refs';
import type { BatchScope, Stage } from '../scope';
import { insertEvent, redactEmails, type StoredEvent } from '../stored-event';
import { linkReferrer, lockSubjects, referrerKeyOf, requireSubject, type Subject, subjectKeyOf } from '../subjects';
import { isAfterWithSkew, recordTouch } from '../touches';
import { storableRef } from './arrival';
import { assertStorableKey } from './keys';
import type { EventHandler, EventOf } from './types';

const DEFAULT_INSTANCE_KEY = 'default';

export const handleStageEntered: EventHandler<'stage.entered'> = async (trx, scope, event) => {
  const { payload } = event;
  const occurredAt = event.occurred_at;
  const stage = scope.stages.get(payload.stage_key);
  if (!stage) throw new EventRejection('unknown_stage_key');
  const instanceKey = instanceKeyOf(scope, stage, payload);
  const progress = progressOf(scope, stage, payload);
  const selfReportedSource = selfReportOf(scope, payload);

  const subjectKey = subjectKeyOf(payload);
  const referrerKey = referrerKeyOf(subjectKey, payload.referrer_subject_id);
  await lockSubjects(trx, scope.orgId, [subjectKey, referrerKey]);
  const subject = await requireSubject(trx, scope, subjectKey);
  const key = stageEnteredDedupeKey({ connectorId: scope.connectorId, eventId: event.event_id });
  // An opted-out person's conversions still count, but nothing stored may point back from them (V3 §4.1 #7).
  const subjectIdHash = subject.optedOut ? null : subject.ledgerHash;
  if (!(await claimDedupe(trx, { orgId: scope.orgId, key, occurredAt, subjectIdHash }))) return 'duplicate';

  const conversionKey: ConversionKey = { orgId: scope.orgId, programId: scope.program.id, subjectId: subject.id, stageId: stage.id, instanceKey };
  const existing = await lockConversion(trx, conversionKey);
  const isReturning = payload.is_returning ?? null;
  if (payload.state_action === 'entered') {
    if (existing?.current_state === 'active') return 'duplicate';
    if (existing) throw new EventRejection('invalid_state_action');
    await insertConversion(trx, conversionKey, stage, { ...progress, enteredAt: occurredAt, selfReportedSource, isReturning });
  } else {
    const state = existing && nextState(payload.state_action, existing.current_state, stage);
    if (!existing || !state) throw new EventRejection('invalid_state_action');
    await updateConversion(trx, scope.orgId, existing, stage, { ...progress, state, selfReportedSource, isReturning });
  }
  if (payload.is_returning != null) await recordReturning(trx, scope.orgId, subject, payload.is_returning);

  const source = subject.optedOut ? {} : await recordInlineSource(trx, scope, event, subject, referrerKey);
  await insertEvent(trx, {
    orgId: scope.orgId,
    programId: scope.program.id,
    connectorId: scope.connectorId,
    eventId: event.event_id,
    eventType: event.event_type,
    occurredAt,
    provenance: event.provenance,
    subjectId: subject.optedOut ? null : subject.id,
    ...source,
    payload: {
      stage_key: payload.stage_key,
      instance_key: instanceKey,
      state_action: payload.state_action,
      completed_section_keys: progress.completedSectionKeys,
      current_section_key: progress.currentSectionKey ?? null,
      last_active_at: payload.last_active_at ?? null,
      is_returning: isReturning,
      self_reported_source: selfReportedSource,
      ...source.payload,
    },
  });
  return 'accepted';
};

function instanceKeyOf(scope: BatchScope, stage: Stage, payload: StageEnteredPayload): string {
  if (!stage.isRepeatable) {
    // Another key would create a second conversion on a stage that everyone enters once.
    if (payload.instance_key !== undefined && payload.instance_key !== DEFAULT_INSTANCE_KEY) throw new EventRejection('invalid_schema');
    return DEFAULT_INSTANCE_KEY;
  }
  if (!scope.manifest.supports_repeat_conversions) throw new EventRejection('capability_disabled');
  if (!payload.instance_key?.trim()) throw new EventRejection('missing_instance_key');
  assertStorableKey(payload.instance_key);
  return payload.instance_key;
}

function progressOf(scope: BatchScope, stage: Stage, payload: StageEnteredPayload): ProgressInput {
  const progress: ProgressInput = {
    completedSectionKeys: payload.completed_section_keys ?? [],
    currentSectionKey: payload.current_section_key,
    lastActiveAt: payload.last_active_at,
  };
  // last_active_at alone is no section progress: every stage has a last activity.
  const reportsSections = progress.completedSectionKeys.length > 0 || Boolean(progress.currentSectionKey);
  if (reportsSections) {
    if (!scope.manifest.supports_stage_progress || !stage.supportsSectionProgress) throw new EventRejection('capability_disabled');
    assertKnownSections(stage, progress);
  }
  if (progress.lastActiveAt && isAfterWithSkew(progress.lastActiveAt, scope.receivedAt.toISOString())) throw new EventRejection('future_timestamp');
  return progress;
}

function selfReportOf(scope: BatchScope, payload: StageEnteredPayload): string | null {
  const text = payload.self_reported_source?.trim();
  if (!text) return null;
  if (!scope.manifest.supports_self_report) throw new EventRejection('capability_disabled');
  if (hasControlChar(text)) throw new EventRejection('invalid_schema');
  const redacted = redactEmails(text);
  if (redacted !== text) scope.warnings.add('self_report_redacted');
  return redacted;
}

async function recordReturning(trx: TenantTx, orgId: string, subject: Subject, isReturning: boolean): Promise<void> {
  await trx.updateTable('subject').set({ is_returning: isReturning }).where('org_id', '=', orgId).where('id', '=', subject.id).execute();
}

type InlineSource = Pick<StoredEvent, 'refCode' | 'clickId' | 'refIntegrity' | 'registryStatus' | 'linkVersionId'> & { payload?: { inline_ref: unknown } };

/**
 * Turns inline_ref into a touch. A conversion is a fact of its own, so attribution metadata that is empty
 * or does not verify only costs the touch and never the conversion (V3 §4.1 #3).
 */
async function recordInlineSource(
  trx: TenantTx,
  scope: BatchScope,
  event: EventOf<'stage.entered'>,
  subject: Subject,
  referrerKey: ReturnType<typeof referrerKeyOf>,
): Promise<InlineSource> {
  const referrer = await linkReferrer(trx, scope, subject, referrerKey);
  const inline = event.payload.inline_ref;
  const utm = isNonEmptyUtm(inline?.utm) ? inline.utm : null;
  if (!inline || (inline.ref === null && utm === null)) return {};

  const occurredAt = event.occurred_at;
  const arrivedAt = inline.arrived_at ?? occurredAt;
  const ref = await resolveInlineRef(trx, scope, inline, { occurredAt, arrivedAt });
  if (ref === 'unusable') return {};
  const { facts } = await recordTouch(trx, scope, {
    subject,
    ref,
    utm,
    via: ref === null ? null : (inline.via ?? null),
    hasReferrer: referrer !== null,
    arrivedAt,
    occurredAt,
    carriedBy: 'inline_conversion',
  });
  return {
    refCode: ref?.ref7 ?? null,
    clickId: ref?.clickId ?? null,
    refIntegrity: ref?.integrity ?? 'utm_only',
    registryStatus: facts.registryStatus,
    linkVersionId: facts.linkVersionId,
    payload: { inline_ref: { ref: ref?.ref ?? null, via: ref === null ? null : storableRef(inline.via), utm, arrived_at: arrivedAt } },
  };
}

async function resolveInlineRef(trx: TenantTx, scope: BatchScope, inline: InlineRef, at: { occurredAt: string; arrivedAt: string }) {
  if (isAfterWithSkew(at.arrivedAt, at.occurredAt)) {
    scope.warnings.add('inline_ref_dropped', 'invalid_timestamp');
    return 'unusable';
  }
  if (inline.ref === null) return null;
  const resolved = await resolveRef(trx, scope, inline.ref, at);
  if (resolved.ok && resolved.ref.placement !== null) return resolved.ref;
  scope.warnings.add('inline_ref_dropped', resolved.ok ? 'unknown_ref' : resolved.reason);
  return 'unusable';
}
