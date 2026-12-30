import type { ActorType, AuditAction, AuditEntry, AuditListDto } from '@waggle/contracts';
import { type JsonValue, type TenantTx, withTenantTx, type Database } from '@waggle/db';
import { type Kysely, sql } from 'kysely';
import { v7 as uuidv7 } from 'uuid';

export type AuditActor = { type: 'user'; userId: string } | { type: 'api_key'; apiKeyId: string } | { type: 'system' };

export interface AuditRecord {
  orgId: string;
  actor: AuditActor;
  action: AuditAction;
  targetType: string;
  targetId: string;
  rowCount?: number;
  /** A short machine-readable code, not free text. */
  reason?: string;
  metadata?: { [key: string]: JsonValue };
}

const EMAIL_LIKE = /[^\s@"'<>(),;:]+@[^\s@"'<>(),;:]+/;

function containsContactData(value: JsonValue | undefined): boolean {
  if (typeof value === 'string') return EMAIL_LIKE.test(value);
  if (Array.isArray(value)) return value.some(containsContactData);
  if (typeof value !== 'object' || value === null) return false;
  return Object.entries(value).some(([key, entry]) => EMAIL_LIKE.test(key) || containsContactData(entry));
}

/**
 * Appends to audit_log inside the caller's transaction, so an audited change and its entry commit
 * together. The table is append-only: contact data written here could never be erased, hence the check.
 */
export async function recordAudit(trx: TenantTx, record: AuditRecord): Promise<void> {
  if (containsContactData([record.targetId, record.reason ?? null, record.metadata ?? null])) {
    throw new TypeError('audit entries must not contain contact data');
  }
  const { actor } = record;
  await trx
    .insertInto('audit_log')
    .values({
      org_id: record.orgId,
      id: uuidv7(),
      actor_type: actor.type satisfies ActorType,
      actor_user_id: actor.type === 'user' ? actor.userId : null,
      actor_api_key_id: actor.type === 'api_key' ? actor.apiKeyId : null,
      action: record.action,
      target_type: record.targetType,
      target_id: record.targetId,
      row_count: record.rowCount ?? null,
      reason: record.reason ?? null,
      metadata_json: record.metadata ?? {},
    })
    .execute();
}

export class InvalidCursorError extends Error {
  override name = 'InvalidCursorError';
  constructor() {
    super('invalid pagination cursor');
  }
}

export interface AuditQuery {
  orgId: string;
  limit: number;
  cursor?: string;
  action?: AuditAction;
}

/** Newest first. Keyset pagination, so entries appended while someone pages never shift a page. */
export async function listAudit(db: Kysely<Database>, query: AuditQuery): Promise<AuditListDto> {
  const after = query.cursor === undefined ? null : decodeCursor(query.cursor);
  const rows = await withTenantTx(db, query.orgId, (trx) => {
    let select = trx
      .selectFrom('audit_log')
      .select([
        'id', 'actor_type', 'actor_user_id', 'actor_api_key_id', 'action', 'target_type', 'target_id', 'row_count', 'reason',
        'metadata_json',
        // As text: a JavaScript Date drops the microseconds, and the cursor would then skip or repeat entries.
        sql<string>`to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`.as('created_at'),
      ])
      .where('org_id', '=', query.orgId)
      .orderBy('audit_log.created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(query.limit + 1);
    if (query.action) select = select.where('action', '=', query.action);
    if (after) select = select.where(sql<boolean>`(audit_log.created_at, id) < (${after.createdAt}::timestamptz, ${after.id}::uuid)`);
    return select.execute();
  });

  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  return {
    items: page.map(({ metadata_json, ...row }): AuditEntry => ({
      ...row,
      target_id: redact(row.target_id) as string,
      reason: redact(row.reason) as string | null,
      metadata: isRecord(metadata_json) ? (redact(metadata_json) as Record<string, JsonValue>) : {},
    })),
    next_cursor: last && rows.length > query.limit ? encodeCursor(last.created_at, last.id) : null,
  };
}

/** Second line of defence for entries written without recordAudit: a contact address never leaves here. */
function redact(value: JsonValue): JsonValue {
  if (typeof value === 'string') return EMAIL_LIKE.test(value) ? '[redacted]' : value;
  if (Array.isArray(value)) return value.map(redact);
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [redact(key) as string, redact(entry)]));
}

function isRecord(value: JsonValue): value is { [key: string]: JsonValue } {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const CURSOR = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z)\|([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

function encodeCursor(createdAt: string, id: string): string {
  return Buffer.from(`${createdAt}|${id}`).toString('base64url');
}

function decodeCursor(cursor: string): { createdAt: string; id: string } {
  const match = CURSOR.exec(Buffer.from(cursor, 'base64url').toString('utf8'));
  if (!match?.[1] || !match[2] || !isCalendarTime(match[1])) throw new InvalidCursorError();
  return { createdAt: match[1], id: match[2] };
}

/** PostgreSQL would fail on anything else. Date.parse alone turns 31 February into 3 March and accepts a year 0. */
function isCalendarTime(text: string): boolean {
  const ms = Date.parse(text);
  return !Number.isNaN(ms) && !text.startsWith('0000') && new Date(ms).toISOString().startsWith(text.slice(0, 19));
}
