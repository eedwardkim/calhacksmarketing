import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { z } from 'zod';
import { INGEST_MAX_EVENTS, QUEUE_BATCH_MAX } from './constants';
import {
  CarriedBySchema,
  ClickOriginSchema,
  DeviceClassSchema,
  IngestProvenanceSchema,
  IngestResultStatusSchema,
  OriginErrorKeySchema,
  ReasonCodeSchema,
  RefIntegritySchema,
  RegistryStatusSchema,
  ReminderArmSchema,
  StateActionSchema,
  SubjectDeletedReasonSchema,
  TouchClassSchema,
  TrafficClassSchema,
} from './enums';
import type { EventType } from './enums';
import {
  CalendarDaySchema,
  CountSchema,
  Hex12Schema,
  IanaTimezoneSchema,
  Iso8601Schema,
  Iso8601UtcSchema,
  UuidSchema,
  UuidV7Schema,
  hasControlChar,
} from './primitives';

// V3 §4.1 and §4.2 wire contracts. Every payload object is strict.

const UTM_MAX_LEN = 128;
// Also matches a percent-encoded "@", which hand-built URLs often carry.
const EMAIL_PATTERN = /[^\s@]+(?:@|%40)[^\s@]+\.[^\s@]+/i;
const SELF_REPORTED_SOURCE_MAX_LEN = 256;
const VERSION_PREFIX = /^v([1-9]\d{0,8})_/;

// --- UTM

export interface Utm {
  source?: string;
  medium?: string;
  campaign?: string;
  content?: string;
  term?: string;
}

function utmValue(lowercase: boolean) {
  return (
    z
      .string()
      .refine((value) => !hasControlChar(value), { message: 'control_character' })
      .transform((value) => (lowercase ? value.trim().toLowerCase() : value.trim()))
      // Aborting on length keeps the email pattern off unbounded input.
      .pipe(
        z
          .string()
          .max(UTM_MAX_LEN, { abort: true })
          .refine((value) => !EMAIL_PATTERN.test(value), { message: 'email_like_value' }),
      )
  );
}

/** Trims every value, lowercases source, medium and campaign, and drops values that end up empty. */
export const UtmSchema = z
  .strictObject({
    source: utmValue(true).optional(),
    medium: utmValue(true).optional(),
    campaign: utmValue(true).optional(),
    content: utmValue(false).optional(),
    term: utmValue(false).optional(),
  })
  .transform((utm): Utm => Object.fromEntries(Object.entries(utm).filter(([, value]) => value)));

export function normalizeUtm(input: Utm): Utm {
  return UtmSchema.parse(input);
}

export function isNonEmptyUtm(utm: Utm | null | undefined): utm is Utm {
  return utm !== null && utm !== undefined && Object.values(utm).some((value) => Boolean(value));
}

// --- Subject keys

export const IdentityNamespaceSchema = z.string().regex(/^[a-z0-9_.-]{1,64}$/);
export const ExternalSubjectIdSchema = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => !value.includes('@'), { message: 'external_subject_id_contains_at' });

/**
 * The explicit version wins, then the v<N>_ prefix, then 1 for unprefixed pilot subjects.
 * Returns null when the explicit version and the prefix disagree.
 */
export function effectiveHmacKeyVersion(externalSubjectId: string, explicitVersion?: number): number | null {
  const prefix = VERSION_PREFIX.exec(externalSubjectId)?.[1];
  const prefixVersion = prefix === undefined ? undefined : Number(prefix);
  if (explicitVersion !== undefined && prefixVersion !== undefined && explicitVersion !== prefixVersion) return null;
  return explicitVersion ?? prefixVersion ?? 1;
}

const subjectKeyShape = {
  identity_namespace: IdentityNamespaceSchema,
  external_subject_id: ExternalSubjectIdSchema,
  hmac_key_version: z.int().positive().optional(),
};

function hmacVersionAgrees(payload: { external_subject_id: string; hmac_key_version?: number | undefined }): boolean {
  return effectiveHmacKeyVersion(payload.external_subject_id, payload.hmac_key_version) !== null;
}

const HMAC_VERSION_CONFLICT = { message: 'hmac_key_version_conflict', path: ['hmac_key_version'] };

function refOrUtmPresent(value: { ref: string | null; utm?: Utm | null | undefined }): boolean {
  return value.ref !== null || isNonEmptyUtm(value.utm);
}

const REF_REQUIRES_UTM = { message: 'null_ref_requires_utm', path: ['ref'] };

// Bounded only: format and signature failures have their own reason codes, reported by the pipeline.
const RefTextSchema = z.string().min(1).max(128);
const StageKeySchema = z.string().min(1);
const SectionKeySchema = z.string().min(1);

// --- The seven payloads

export const ArrivalPayloadSchema = z
  .strictObject({
    ref: RefTextSchema.nullable(),
    click_id: Hex12Schema.nullable(),
    click_origin: ClickOriginSchema,
    via: RefTextSchema.nullable(),
    carry: z.boolean(),
    traffic_class: TrafficClassSchema,
    device_class: DeviceClassSchema,
    ref_integrity: RefIntegritySchema,
    registry_status: RegistryStatusSchema,
    is_nurture: z.boolean().optional(),
    utm: UtmSchema.nullable().optional(),
  })
  .refine((p) => !p.carry || (p.click_origin === 'origin_arrival' && p.click_id !== null), {
    message: 'carry_requires_origin_arrival_and_click_id',
    path: ['carry'],
  });
export type ArrivalPayload = z.infer<typeof ArrivalPayloadSchema>;

export const TouchBoundPayloadSchema = z
  .strictObject({
    ...subjectKeyShape,
    ref: RefTextSchema.nullable(),
    click_id: Hex12Schema.nullable(),
    via: RefTextSchema.nullable(),
    arrived_at: Iso8601Schema,
    carried_by: CarriedBySchema,
    ref_integrity: RefIntegritySchema,
    registry_status: RegistryStatusSchema,
    touch_class: TouchClassSchema,
    is_nurture: z.boolean(),
    utm: UtmSchema.nullable().optional(),
    referrer_subject_id: ExternalSubjectIdSchema.nullable().optional(),
  })
  .refine(hmacVersionAgrees, HMAC_VERSION_CONFLICT)
  .refine(refOrUtmPresent, REF_REQUIRES_UTM);
export type TouchBoundPayload = z.infer<typeof TouchBoundPayloadSchema>;

/**
 * May be empty, unlike touch.bound: without a ref and a non-empty utm the pipeline synthesizes no touch,
 * but the conversion that carries it still counts (V3 §4.1 #3).
 */
export const InlineRefSchema = z.strictObject({
  ref: RefTextSchema.nullable(),
  via: RefTextSchema.nullable().optional(),
  utm: UtmSchema.nullable().optional(),
  arrived_at: Iso8601Schema.nullable().optional(),
});
export type InlineRef = z.infer<typeof InlineRefSchema>;

export const StageEnteredPayloadSchema = z
  .strictObject({
    ...subjectKeyShape,
    stage_key: StageKeySchema,
    // Whether it is mandatory depends on program_stage.is_repeatable, which only the pipeline knows.
    instance_key: z.string().min(1).optional(),
    state_action: StateActionSchema,
    completed_section_keys: z.array(SectionKeySchema).optional(),
    current_section_key: SectionKeySchema.nullable().optional(),
    last_active_at: Iso8601Schema.nullable().optional(),
    is_returning: z.boolean().nullable().optional(),
    referrer_subject_id: ExternalSubjectIdSchema.nullable().optional(),
    self_reported_source: z
      .string()
      .max(SELF_REPORTED_SOURCE_MAX_LEN)
      .refine((value) => !hasControlChar(value), { message: 'control_character' })
      .nullable()
      .optional(),
    inline_ref: InlineRefSchema.nullable().optional(),
  })
  .refine(hmacVersionAgrees, HMAC_VERSION_CONFLICT);
export type StageEnteredPayload = z.infer<typeof StageEnteredPayloadSchema>;

export const StageProgressPayloadSchema = z
  .strictObject({
    ...subjectKeyShape,
    stage_key: StageKeySchema,
    completed_section_keys: z.array(SectionKeySchema),
    current_section_key: SectionKeySchema.nullable().optional(),
    last_active_at: Iso8601Schema,
  })
  .refine(hmacVersionAgrees, HMAC_VERSION_CONFLICT);
export type StageProgressPayload = z.infer<typeof StageProgressPayloadSchema>;

export const StageCountsSchema = z.strictObject({
  entered: CountSchema,
  active: CountSchema,
  withdrawn: CountSchema,
  reversed: CountSchema,
});
export type StageCounts = z.infer<typeof StageCountsSchema>;

/** All counts are cumulative program-to-date snapshots at the end of `day` in the program timezone. */
export const DailyTotalsPayloadSchema = z.strictObject({
  day: CalendarDaySchema,
  timezone: IanaTimezoneSchema,
  arrivals_count: CountSchema,
  binds_count: CountSchema,
  opt_outs_count: CountSchema,
  stage_counts: z.record(StageKeySchema, StageCountsSchema),
  error_counts: z.record(OriginErrorKeySchema, CountSchema),
});
export type DailyTotalsPayload = z.infer<typeof DailyTotalsPayloadSchema>;

export const ReminderAssignedPayloadSchema = z
  .strictObject({
    ...subjectKeyShape,
    campaign_key: z.string().min(1),
    run_id: UuidSchema,
    arm: ReminderArmSchema,
    template_key: z.string().min(1).nullable().optional(),
  })
  .refine(hmacVersionAgrees, HMAC_VERSION_CONFLICT);
export type ReminderAssignedPayload = z.infer<typeof ReminderAssignedPayloadSchema>;

export const SubjectDeletedPayloadSchema = z
  .strictObject({
    ...subjectKeyShape,
    reason: SubjectDeletedReasonSchema,
    requested_at: Iso8601Schema,
  })
  .refine(hmacVersionAgrees, HMAC_VERSION_CONFLICT);
export type SubjectDeletedPayload = z.infer<typeof SubjectDeletedPayloadSchema>;

// --- Batch envelope

function eventOf<Type extends EventType, Payload extends z.ZodType>(type: Type, payload: Payload) {
  return z.strictObject({
    event_id: z.string().min(1).max(128),
    event_type: z.literal(type),
    occurred_at: Iso8601UtcSchema,
    provenance: IngestProvenanceSchema,
    payload,
  });
}

export const EventEnvelopeSchema = z.discriminatedUnion('event_type', [
  eventOf('arrival', ArrivalPayloadSchema),
  eventOf('touch.bound', TouchBoundPayloadSchema),
  eventOf('stage.entered', StageEnteredPayloadSchema),
  eventOf('stage.progress', StageProgressPayloadSchema),
  eventOf('daily_totals', DailyTotalsPayloadSchema),
  eventOf('reminder.assigned', ReminderAssignedPayloadSchema),
  eventOf('subject.deleted', SubjectDeletedPayloadSchema),
]);
export type EventEnvelope = z.infer<typeof EventEnvelopeSchema>;

const batchHeaderShape = {
  schema_version: z.literal(1),
  program_key: z.string().min(1),
  batch_id: UuidV7Schema,
  sent_at: Iso8601UtcSchema,
};

export const IngestBatchRequestSchema = z.strictObject({
  ...batchHeaderShape,
  events: z.array(EventEnvelopeSchema).min(1).max(INGEST_MAX_EVENTS),
});
export type IngestBatchRequest = z.infer<typeof IngestBatchRequestSchema>;

/**
 * Envelope check that leaves events unparsed. One bad event must become a rejected entry in a 207
 * response, not a failure of the whole batch (§4.1).
 */
export const IngestBatchShellSchema = z.strictObject({
  ...batchHeaderShape,
  events: z.array(z.unknown()).min(1).max(INGEST_MAX_EVENTS),
});
export type IngestBatchShell = z.infer<typeof IngestBatchShellSchema>;

export const IngestEventResultSchema = z.strictObject({
  index: CountSchema,
  event_id: z.string(),
  status: IngestResultStatusSchema,
  reason_code: ReasonCodeSchema,
  retryable: z.boolean(),
});
export type IngestEventResult = z.infer<typeof IngestEventResultSchema>;

export const IngestBatchResponseSchema = z.strictObject({
  batch_id: UuidV7Schema,
  received_at: Iso8601Schema,
  summary: z.strictObject({ accepted: CountSchema, duplicate: CountSchema, rejected: CountSchema }),
  results: z.array(IngestEventResultSchema),
});
export type IngestBatchResponse = z.infer<typeof IngestBatchResponseSchema>;

// --- Edge to core (§4.2)

export const EdgeBatchItemSchema = z
  .strictObject({
    event_id: UuidV7Schema,
    org_id: UuidSchema.nullable(),
    program_id: UuidSchema.nullable(),
    host_id: UuidSchema,
    placement_ref_id: UuidSchema.nullable(),
    ref_code: RefTextSchema,
    click_id: Hex12Schema.nullable(),
    is_nurture: z.boolean(),
    click_origin: z.literal('edge_redirect'),
    ref_integrity: z.enum(['signed_click', 'registry_bare']).nullable(),
    registry_status: RegistryStatusSchema,
    traffic_class: TrafficClassSchema,
    device_class: DeviceClassSchema,
    via_ref: RefTextSchema.nullable(),
    carry: z.literal(false),
    occurred_at: Iso8601UtcSchema,
  })
  .refine(
    // A KV hit names the whole tenant. A miss names none of it, and nothing was minted or verified (§3.2).
    (item) =>
      item.org_id !== null
        ? item.program_id !== null && item.placement_ref_id !== null
        : item.program_id === null &&
          item.placement_ref_id === null &&
          item.click_id === null &&
          item.ref_integrity === null &&
          !item.is_nurture,
    { message: 'tenant_fields_must_be_all_or_none', path: ['org_id'] },
  );
export type EdgeBatchItem = z.infer<typeof EdgeBatchItemSchema>;

/** The batch id travels in the X-Batch-Id header, where the push signature covers it. */
export const EdgeBatchRequestSchema = z.strictObject({
  events: z.array(EdgeBatchItemSchema).min(1).max(QUEUE_BATCH_MAX),
});
export type EdgeBatchRequest = z.infer<typeof EdgeBatchRequestSchema>;

// --- Dedupe keys (§4.1). None of them embeds a plaintext external_subject_id.

export const EDGE_SOURCE_NAMESPACE = 'edge';
export const CARRY_SOURCE_NAMESPACE = 'core:carry';

export interface DedupeKey {
  source_namespace: string;
  dedupe_key: string;
}

/** First day of the UTC month of occurred_at, as YYYY-MM-01. */
export function bucketMonth(occurredAt: string): string {
  return `${toUtcIso(occurredAt).slice(0, 7)}-01`;
}

export function edgeArrivalDedupeKey(input: {
  placementRefId: string | null;
  clickId: string | null;
  eventId: string;
}): DedupeKey {
  return {
    source_namespace: EDGE_SOURCE_NAMESPACE,
    dedupe_key: `arr:${input.placementRefId ?? 'unk'}:${input.clickId ?? input.eventId}`,
  };
}

export function originArrivalDedupeKey(input: {
  connectorId: string;
  clickId: string | null;
  eventId: string;
}): DedupeKey {
  return {
    source_namespace: `origin:${input.connectorId}`,
    dedupe_key: `arr:${input.clickId ?? input.eventId}:first`,
  };
}

/** Shared by carried arrivals and duplicate binds, so together they count at most once per UTC hour. */
export function carryDedupeKey(input: {
  placementRefId: string | null;
  refCode: string;
  clickId: string;
  occurredAt: string;
}): DedupeKey {
  const hour = toUtcIso(input.occurredAt).slice(0, 13).replace(/[-T]/g, '');
  return {
    source_namespace: CARRY_SOURCE_NAMESPACE,
    dedupe_key: `carry:${input.placementRefId ?? `unk:${input.refCode}`}:${input.clickId}:${hour}`,
  };
}

export function touchBoundDedupeKey(input: { connectorId: string; eventId: string }): DedupeKey {
  return ingestDedupeKey(input.connectorId, `tb:${input.eventId}`);
}

export function stageEnteredDedupeKey(input: { connectorId: string; eventId: string }): DedupeKey {
  return ingestDedupeKey(input.connectorId, `se:${input.eventId}`);
}

export function stageProgressDedupeKey(input: { connectorId: string; eventId: string }): DedupeKey {
  return ingestDedupeKey(input.connectorId, `sp:${input.eventId}`);
}

export function dailyTotalsDedupeKey(input: { connectorId: string; eventId: string }): DedupeKey {
  return ingestDedupeKey(input.connectorId, `dt:${input.eventId}`);
}

export function reminderAssignedDedupeKey(input: {
  connectorId: string;
  runId: string;
  ledgerHash: string;
  campaignKey: string;
}): DedupeKey {
  const digest = bytesToHex(sha256(utf8ToBytes(`${input.ledgerHash}:${input.campaignKey}`)));
  return ingestDedupeKey(input.connectorId, `ra:${input.runId}:${digest}`);
}

export function subjectDeletedDedupeKey(input: { connectorId: string; eventId: string }): DedupeKey {
  return ingestDedupeKey(input.connectorId, `sd:${input.eventId}`);
}

export function sendgridDedupeKey(input: { connectionId: string; sgEventId: string }): DedupeKey {
  return { source_namespace: `sendgrid:${input.connectionId}`, dedupe_key: input.sgEventId };
}

function ingestDedupeKey(connectorId: string, dedupeKey: string): DedupeKey {
  return { source_namespace: `ingest:${connectorId}`, dedupe_key: dedupeKey };
}

function toUtcIso(timestamp: string): string {
  return new Date(Iso8601Schema.parse(timestamp)).toISOString();
}
