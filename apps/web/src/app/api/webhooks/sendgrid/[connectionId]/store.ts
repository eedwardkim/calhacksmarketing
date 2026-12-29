import { type DeliveryEventType, type DeliveryRecord, messageIdHash } from '@waggle/connectors-sendgrid';
import { EVENT_RETENTION_MONTHS, MESSAGE_HASH_TTL_D } from '@waggle/contracts/constants';
import { bucketMonth, sendgridDedupeKey } from '@waggle/contracts/ingest';
import type { TenantTx } from '@waggle/db';
import { sql } from 'kysely';
import { v7 as uuidv7 } from 'uuid';

// One delivery can hold thousands of events, so every statement takes its rows as a single JSON parameter:
// PostgreSQL allows 65,535 parameters per statement.

const DAY_MS = 86_400_000;
/** Pinned until MESSAGE_HASH_KEY_B64 becomes a keyring (V3 §4.4). */
const MESSAGE_HASH_KEY_VERSION = 1;

export interface DeliveryTarget {
  orgId: string;
  programId: string;
  connectionId: string;
  messageHashKey: Uint8Array;
  receivedAt: Date;
}

/** Counts every event that was not seen before and returns how many there were. Needs the tenant context. */
export async function storeDeliveries(trx: TenantTx, target: DeliveryTarget, records: readonly DeliveryRecord[]): Promise<number> {
  // message_hash_log and metric_snapshot have no unique key for these rows, so parallel deliveries of one
  // connection would insert the same message or day twice.
  const { source_namespace } = sendgridDedupeKey({ connectionId: target.connectionId, sgEventId: '' });
  await sql`select pg_advisory_xact_lock(hashtextextended(${source_namespace}::text, 0))`.execute(trx);

  const fresh = await claimNewEvents(trx, target, records);
  if (fresh.length > 0) {
    await logMessages(trx, target, fresh);
    await countEvents(trx, target, fresh);
  }
  return fresh.length;
}

async function claimNewEvents(trx: TenantTx, target: DeliveryTarget, records: readonly DeliveryRecord[]): Promise<DeliveryRecord[]> {
  const byEventId = new Map(records.map((record) => [record.sgEventId, record]));
  const claims = [...byEventId.values()].map(({ sgEventId, occurredAt }) => ({
    ...sendgridDedupeKey({ connectionId: target.connectionId, sgEventId }),
    bucket_month: bucketMonth(occurredAt),
    expires_at: dedupeExpiry(occurredAt),
  }));
  // subject_id_hash stays NULL: a delivery event is never tied to a subject.
  const { rows } = await sql<{ dedupe_key: string }>`
    insert into event_dedupe (org_id, bucket_month, source_namespace, dedupe_key, expires_at)
    select ${target.orgId}::uuid, c.bucket_month, c.source_namespace, c.dedupe_key, c.expires_at
    from json_to_recordset(${JSON.stringify(claims)}::json)
      as c (bucket_month date, source_namespace text, dedupe_key text, expires_at timestamptz)
    on conflict do nothing
    returning dedupe_key
  `.execute(trx);
  return rows.map((row) => byEventId.get(row.dedupe_key)).filter((record) => record !== undefined);
}

/** A day that the target month lacks rolls over into the next one, which only ever keeps the row longer. */
function dedupeExpiry(occurredAt: string): string {
  const expiry = new Date(occurredAt);
  expiry.setUTCMonth(expiry.getUTCMonth() + EVENT_RETENTION_MONTHS);
  return expiry.toISOString();
}

/** Keeps one row per message with its latest event; an event that arrives out of order changes nothing. */
async function logMessages(trx: TenantTx, { orgId, programId, connectionId, messageHashKey }: DeliveryTarget, fresh: readonly DeliveryRecord[]): Promise<void> {
  const latest = new Map<string, DeliveryRecord>();
  for (const record of fresh) {
    if (record.sgMessageId === null) continue;
    const hash = messageIdHash(messageHashKey, { orgId, connectionId, sgMessageId: record.sgMessageId });
    const known = latest.get(hash);
    if (!known || known.occurredAt <= record.occurredAt) latest.set(hash, record);
  }
  if (latest.size === 0) return;

  const messages = [...latest].map(([hash, { type, occurredAt }]) => ({
    id: uuidv7(),
    hash,
    event_type: type,
    occurred_at: occurredAt,
    delete_by: new Date(Date.parse(occurredAt) + MESSAGE_HASH_TTL_D * DAY_MS).toISOString(),
  }));
  await sql`
    with latest as (
      select * from json_to_recordset(${JSON.stringify(messages)}::json)
        as l (id uuid, hash text, event_type text, occurred_at timestamptz, delete_by timestamptz)
    ), updated as (
      update message_hash_log m
      set last_event_type = l.event_type, occurred_at = l.occurred_at, delete_by = l.delete_by
      from latest l
      where m.org_id = ${orgId}::uuid and m.connection_id = ${connectionId}::uuid and m.sg_message_id_hash = l.hash
        and m.occurred_at <= l.occurred_at
    )
    insert into message_hash_log
      (org_id, id, connection_id, program_id, sg_message_id_hash, hmac_key_version, last_event_type, occurred_at, delete_by)
    select ${orgId}::uuid, l.id, ${connectionId}::uuid, ${programId}::uuid, l.hash, ${MESSAGE_HASH_KEY_VERSION}::int,
      l.event_type, l.occurred_at, l.delete_by
    from latest l
    where not exists (
      select 1 from message_hash_log m
      where m.org_id = ${orgId}::uuid and m.connection_id = ${connectionId}::uuid and m.sg_message_id_hash = l.hash)
  `.execute(trx);
}

interface DailyCount {
  id: string;
  metric_key: DeliveryEventType;
  added: number;
  window_start: string;
  window_end: string;
  provisional: boolean;
}

/** One aggregate per event type and UTC day, reported by the provider and not measured by us. */
async function countEvents(trx: TenantTx, { orgId, connectionId, receivedAt }: DeliveryTarget, fresh: readonly DeliveryRecord[]): Promise<void> {
  const counts = new Map<string, DailyCount>();
  for (const { type, occurredAt } of fresh) {
    const key = `${type} ${occurredAt.slice(0, 10)}`;
    const count = counts.get(key) ?? newDailyCount(type, occurredAt, receivedAt);
    count.added += 1;
    counts.set(key, count);
  }
  await sql`
    with added as (
      select * from json_to_recordset(${JSON.stringify([...counts.values()])}::json)
        as a (id uuid, metric_key text, added int, window_start timestamptz, window_end timestamptz, provisional boolean)
    ), updated as (
      update metric_snapshot s
      set metric_value = s.metric_value + a.added, observed_at = ${receivedAt.toISOString()}::timestamptz, provisional = a.provisional
      from added a
      where s.org_id = ${orgId}::uuid and s.connection_id = ${connectionId}::uuid and s.external_object_id is null
        and s.metric_key = a.metric_key and s.window_start = a.window_start and s.window_end = a.window_end
      returning a.id
    )
    insert into metric_snapshot
      (org_id, id, connection_id, metric_key, metric_value, window_start, window_end, observed_at, provisional, provenance)
    select ${orgId}::uuid, a.id, ${connectionId}::uuid, a.metric_key, a.added, a.window_start, a.window_end,
      ${receivedAt.toISOString()}::timestamptz, a.provisional, 'platform_reported'
    from added a
    where a.id not in (select id from updated)
  `.execute(trx);
}

function newDailyCount(type: DeliveryEventType, occurredAt: string, receivedAt: Date): DailyCount {
  const start = Date.parse(`${occurredAt.slice(0, 10)}T00:00:00.000Z`);
  const end = start + DAY_MS;
  return {
    id: uuidv7(),
    metric_key: type,
    added: 0,
    window_start: new Date(start).toISOString(),
    window_end: new Date(end).toISOString(),
    provisional: end > receivedAt.getTime(),
  };
}
