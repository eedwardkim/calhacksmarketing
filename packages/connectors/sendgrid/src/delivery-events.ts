import { CLOCK_SKEW_MAX_S, MESSAGE_HASH_TTL_D } from '@waggle/contracts/constants';
import { normalizeMessageId } from './message-id-hash';

const COUNTED_EVENT_TYPES = [
  'delivered',
  'bounce',
  'dropped',
  'spamreport',
  'unsubscribe',
  'group_unsubscribe',
  'group_resubscribe',
] as const;
export type DeliveryEventType = (typeof COUNTED_EVENT_TYPES)[number];

/** All that leaves this module. Recipient, address, user agent, URL and reason have no field to travel in. */
export interface DeliveryRecord {
  sgEventId: string;
  type: DeliveryEventType;
  /** ISO 8601 in UTC. */
  occurredAt: string;
  /** Raw, for messageIdHash only. */
  sgMessageId: string | null;
}

export interface ParsedDeliveries {
  records: DeliveryRecord[];
  dropped: number;
}

export class DeliveryBodyError extends Error {
  constructor() {
    super('a delivery body must be an array of events');
    this.name = 'DeliveryBodyError';
  }
}

const EVENT_ID_MAX_CHARS = 512;
// Control characters, anything shaped like an email address, and lone surrogates, which UTF-8 storage would
// replace so that two different ids become one.
const UNUSABLE_EVENT_ID = /[\p{Cc}\p{Cs}@]|%40/u;

/** The V3 §4.4 filter, applied in memory before anything is written. Everything not explicitly kept is dropped. */
export function parseDeliveryEvents(
  body: unknown,
  { allowedCategories, now }: { allowedCategories: readonly string[]; now: Date },
): ParsedDeliveries {
  if (!Array.isArray(body)) throw new DeliveryBodyError();
  const events: readonly unknown[] = body;
  const allowed = new Set(allowedCategories);
  const records = events.map((event) => toRecord(event, allowed, now)).filter((record) => record !== null);
  return { records, dropped: events.length - records.length };
}

function toRecord(event: unknown, allowed: ReadonlySet<string>, now: Date): DeliveryRecord | null {
  if (typeof event !== 'object' || event === null) return null;
  const { event: type, category, timestamp, sg_event_id: sgEventId, sg_message_id: sgMessageId } = event as Record<string, unknown>;
  if (!isCountedType(type) || !hasAllowedCategory(category, allowed)) return null;
  if (!isUsableEventId(sgEventId) || !isUsableTimestamp(timestamp, now)) return null;
  return {
    sgEventId,
    type,
    occurredAt: new Date(timestamp * 1000).toISOString(),
    sgMessageId: typeof sgMessageId === 'string' && normalizeMessageId(sgMessageId) !== '' ? sgMessageId : null,
  };
}

function isCountedType(value: unknown): value is DeliveryEventType {
  return (COUNTED_EVENT_TYPES as readonly unknown[]).includes(value);
}

/** The provider sends one category as a string and several as an array. */
function hasAllowedCategory(category: unknown, allowed: ReadonlySet<string>): boolean {
  const categories: readonly unknown[] = Array.isArray(category) ? category : [category];
  return categories.some((value) => typeof value === 'string' && allowed.has(value));
}

function isUsableEventId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= EVENT_ID_MAX_CHARS && !UNUSABLE_EVENT_ID.test(value);
}

/**
 * The provider gives up on an event within days. An older one could only create a message hash that is
 * already past its deletion date, or a dedupe row outside every monthly partition.
 */
function isUsableTimestamp(value: unknown, now: Date): value is number {
  if (!Number.isInteger(value)) return false;
  const ageSeconds = now.getTime() / 1000 - (value as number);
  return ageSeconds >= -CLOCK_SKEW_MAX_S && ageSeconds < MESSAGE_HASH_TTL_D * 86_400;
}
