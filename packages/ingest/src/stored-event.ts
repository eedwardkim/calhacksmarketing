import { EVENT_RETENTION_MONTHS } from '@waggle/contracts/constants';
import type { ClickOrigin, DeviceClass, EventType, Provenance, RefIntegrity, RegistryStatus, TrafficClass } from '@waggle/contracts/enums';
import type { TenantTx } from '@waggle/db';
import { sql } from 'kysely';
import { v7 as uuidv7 } from 'uuid';
import { EventRejection } from './errors';

const INGEST_SCHEMA_VERSION = 1;

// Each pattern matches exactly the texts that event_payload_no_raw_identity (0040) refuses, but looks at one
// character before the "@" only. The database's leading [...]+ would backtrack quadratically here.
const EMAIL_SHAPED = /[a-z0-9._%+-](?:@|%40)[a-z0-9-]+\.[a-z0-9-]/i;
const LEDGER_HASH = /el_v\d+_[0-9a-f]{64}/i;
/** Wider than the database check: also non-ASCII mailboxes. Only for short text. */
const EMAIL_LIKE_TOKEN = /[^\s@]+(?:@|%40)[^\s@]+\.[^\s@]+/i;

export function isEmailShaped(text: string): boolean {
  return EMAIL_SHAPED.test(text);
}

/** People type addresses into free-text answers. The rest of the answer stays useful. */
export function redactEmails(text: string): string {
  return text
    .split(/(\s+)/)
    .map((token) => (EMAIL_LIKE_TOKEN.test(token) || EMAIL_SHAPED.test(token) ? '[redacted]' : token))
    .join('');
}

export interface StoredEvent {
  orgId: string;
  programId: string;
  connectorId: string | null;
  eventId: string;
  eventType: EventType;
  occurredAt: string;
  provenance: Provenance;
  /** Never an external id, a key version or a ledger hash. */
  payload: Record<string, unknown>;
  subjectId?: string | null;
  clickOrigin?: ClickOrigin;
  carry?: boolean;
  trafficClass?: TrafficClass;
  deviceClass?: DeviceClass;
  refCode?: string | null;
  clickId?: string | null;
  refIntegrity?: RefIntegrity | null;
  registryStatus?: RegistryStatus | null;
  linkVersionId?: string | null;
}

export async function insertEvent(trx: TenantTx, event: StoredEvent): Promise<void> {
  const payload = JSON.stringify(event.payload);
  if (EMAIL_SHAPED.test(payload) || LEDGER_HASH.test(payload)) throw new EventRejection('invalid_schema');
  await trx
    .insertInto('event')
    .values({
      org_id: event.orgId,
      occurred_at: event.occurredAt,
      id: uuidv7(),
      event_id: event.eventId,
      event_type: event.eventType,
      schema_version: INGEST_SCHEMA_VERSION,
      program_id: event.programId,
      connector_id: event.connectorId,
      subject_id: event.subjectId ?? null,
      click_origin: event.clickOrigin ?? 'none',
      carry: event.carry ?? false,
      traffic_class: event.trafficClass ?? 'unknown',
      device_class: event.deviceClass ?? 'unknown',
      ref_code: event.refCode ?? null,
      click_id: event.clickId ?? null,
      ref_integrity: event.refIntegrity ?? null,
      registry_status: event.registryStatus ?? null,
      link_version_id: event.linkVersionId ?? null,
      payload_json: payload,
      provenance: event.provenance,
      delete_by: sql<Date>`${event.occurredAt}::timestamptz + make_interval(months => ${EVENT_RETENTION_MONTHS})`,
    })
    .execute();
}
