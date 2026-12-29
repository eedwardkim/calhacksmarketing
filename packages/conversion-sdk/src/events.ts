import {
  type DailyTotalsPayload,
  type DataProvenanceClass,
  type EventEnvelope,
  EventEnvelopeSchema,
  type EventType,
  type IngestProvenance,
  IngestProvenanceSchema,
  type ReminderAssignedPayload,
  type StageEnteredPayload,
  type StageProgressPayload,
  type SubjectDeletedPayload,
  type SubjectHmacKeyring,
} from '@waggle/contracts';
import { v7 as uuidv7 } from 'uuid';
import type { OriginProgramConfig } from './config';
import { allExternalSubjectIds, deriveExternalSubjectId, type DerivedSubjectId } from './subject';

// Events of V3 §4.1 as the origin writes them to its outbox. The event id is fixed here, so every retry of
// the same outbox row deduplicates in core.

type PayloadOf<Type extends EventType> = Extract<EventEnvelope, { event_type: Type }>['payload'];

/** Throws on a payload that breaks the wire contract, so it never reaches the outbox. */
export function buildEvent<Type extends EventType>(
  type: Type,
  payload: PayloadOf<Type>,
  occurredAt: Date,
  provenance: IngestProvenance,
): EventEnvelope {
  return EventEnvelopeSchema.parse({
    event_id: uuidv7(),
    event_type: type,
    occurred_at: occurredAt.toISOString(),
    provenance,
    payload,
  });
}

export interface SubjectDeps {
  config: Pick<OriginProgramConfig, 'identityNamespace'>;
  /** SUBJECT_HMAC_KEYS_JSON */
  subjectKeys: SubjectHmacKeyring;
}

type SubjectFields = Required<Pick<StageProgressPayload, 'identity_namespace' | 'external_subject_id' | 'hmac_key_version'>>;

export function subjectFields({ config, subjectKeys }: SubjectDeps, originUserId: string): SubjectFields {
  return wireSubject(config.identityNamespace, deriveExternalSubjectId(subjectKeys, config.identityNamespace, originUserId));
}

function wireSubject(identityNamespace: string, subject: DerivedSubjectId): SubjectFields {
  return {
    identity_namespace: identityNamespace,
    external_subject_id: subject.externalSubjectId,
    hmac_key_version: subject.hmacKeyVersion,
  };
}

/** The pseudonym of the person who referred this one, or null. */
export function referrerSubjectId(deps: SubjectDeps, referrerOriginUserId: string | null | undefined): string | null {
  return referrerOriginUserId ? subjectFields(deps, referrerOriginUserId).external_subject_id : null;
}

interface SubjectEventInput<Payload> {
  /** The origin's own opaque user id. It is hashed here and never leaves the origin. */
  originUserId: string;
  occurredAt: Date;
  payload: Omit<Payload, keyof SubjectFields | 'referrer_subject_id'>;
}

export interface EventBuilders {
  stageEntered(input: SubjectEventInput<StageEnteredPayload> & { referrerOriginUserId?: string | null }): EventEnvelope;
  stageProgress(input: SubjectEventInput<StageProgressPayload>): EventEnvelope;
  dailyTotals(input: { occurredAt: Date; payload: DailyTotalsPayload }): EventEnvelope;
  reminderAssigned(input: SubjectEventInput<ReminderAssignedPayload>): EventEnvelope;
  /**
   * One event per key in the ring. Core cannot relate the ids of two key versions, so an erasure or opt-out
   * must name each id under which this person was ever reported.
   */
  subjectDeleted(input: SubjectEventInput<SubjectDeletedPayload>): EventEnvelope[];
}

export interface EventBuilderDeps extends SubjectDeps {
  config: Pick<OriginProgramConfig, 'identityNamespace' | 'manifest'>;
}

/** Platform data has its own way into core and must never look like something the origin measured (V3 §4.1). */
function provenanceOf(dataClass: DataProvenanceClass): IngestProvenance {
  const parsed = IngestProvenanceSchema.safeParse(dataClass);
  if (!parsed.success) throw new RangeError(`a connector with ${dataClass} data cannot report conversions`);
  return parsed.data;
}

export function createEventBuilders(deps: EventBuilderDeps): EventBuilders {
  const { config, subjectKeys } = deps;
  const provenance = provenanceOf(config.manifest.data_provenance_class);

  return {
    stageEntered: ({ originUserId, referrerOriginUserId, occurredAt, payload }) =>
      buildEvent(
        'stage.entered',
        { ...payload, ...subjectFields(deps, originUserId), referrer_subject_id: referrerSubjectId(deps, referrerOriginUserId) },
        occurredAt,
        provenance,
      ),
    stageProgress: ({ originUserId, occurredAt, payload }) =>
      buildEvent('stage.progress', { ...payload, ...subjectFields(deps, originUserId) }, occurredAt, provenance),
    dailyTotals: ({ occurredAt, payload }) => buildEvent('daily_totals', payload, occurredAt, provenance),
    reminderAssigned: ({ originUserId, occurredAt, payload }) =>
      buildEvent('reminder.assigned', { ...payload, ...subjectFields(deps, originUserId) }, occurredAt, provenance),
    subjectDeleted: ({ originUserId, occurredAt, payload }) =>
      allExternalSubjectIds(subjectKeys, config.identityNamespace, originUserId).map((subject) =>
        buildEvent('subject.deleted', { ...payload, ...wireSubject(config.identityNamespace, subject) }, occurredAt, provenance),
      ),
  };
}
