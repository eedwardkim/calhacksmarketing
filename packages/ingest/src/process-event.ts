import { REF_EPOCH_UNIX_S } from '@waggle/contracts/constants';
import { EVENT_TYPES, type ReasonCode } from '@waggle/contracts/enums';
import { type EventEnvelope, EventEnvelopeSchema } from '@waggle/contracts/ingest';
import { hasControlChar } from '@waggle/contracts/primitives';
import { type Database, isPgError, type TenantTx, withTenantTx } from '@waggle/db';
import type { Kysely } from 'kysely';
import type { z } from 'zod';
import { EventRejection } from './errors';
import { handleArrival } from './handlers/arrival';
import { handleDailyTotals } from './handlers/daily-totals';
import { handleReminderAssigned } from './handlers/reminder-assigned';
import { handleStageEntered } from './handlers/stage-entered';
import { handleStageProgress } from './handlers/stage-progress';
import { handleSubjectDeleted } from './handlers/subject-deleted';
import { handleTouchBound } from './handlers/touch-bound';
import type { BatchScope } from './scope';
import { isEmailShaped } from './stored-event';
import { isAfterWithSkew } from './touches';
import type { Warnings } from './warnings';

/** Parses and processes one event of a batch in a transaction of its own (V3 §4.1). */
export async function processEvent(db: Kysely<Database>, scope: BatchScope, input: unknown): Promise<ReasonCode> {
  const parsed = EventEnvelopeSchema.safeParse(input);
  if (!parsed.success) return rejectionOf(input, parsed.error);
  const event = parsed.data;
  if (hasControlChar(event.event_id) || isEmailShaped(event.event_id)) return 'invalid_schema';
  const timestampProblem = checkOccurredAt(event.occurred_at, scope.receivedAt);
  if (timestampProblem) return timestampProblem;
  return settle(scope.warnings, () => withTenantTx(db, scope.orgId, (trx) => dispatch(trx, scope, event)));
}

function dispatch(trx: TenantTx, scope: BatchScope, event: EventEnvelope): Promise<'accepted' | 'duplicate'> {
  switch (event.event_type) {
    case 'arrival': return handleArrival(trx, scope, event);
    case 'touch.bound': return handleTouchBound(trx, scope, event);
    case 'stage.entered': return handleStageEntered(trx, scope, event);
    case 'stage.progress': return handleStageProgress(trx, scope, event);
    case 'daily_totals': return handleDailyTotals(trx, scope, event);
    case 'reminder.assigned': return handleReminderAssigned(trx, scope, event);
    case 'subject.deleted': return handleSubjectDeleted(trx, scope, event);
  }
}

export function checkOccurredAt(occurredAt: string, receivedAt: Date): 'future_timestamp' | 'invalid_timestamp' | null {
  if (isAfterWithSkew(occurredAt, receivedAt.toISOString())) return 'future_timestamp';
  // Nothing was tracked before the ref epoch, and there is no partition for it.
  return Date.parse(occurredAt) < REF_EPOCH_UNIX_S * 1000 ? 'invalid_timestamp' : null;
}

/** Runs one event transaction and names its result. Never throws: one event cannot fail the batch. */
export async function settle(warnings: Warnings, run: () => Promise<'accepted' | 'duplicate'>): Promise<ReasonCode> {
  try {
    return (await run()) === 'accepted' ? 'ok' : 'duplicate_event';
  } catch (error) {
    if (error instanceof EventRejection) return error.reason;
    if (isPgError(error, '23514', 'event_payload_no_raw_identity')) return 'invalid_schema';
    const code = sqlState(error);
    if (code?.startsWith('22')) {
      // A value PostgreSQL cannot represent, such as a NUL character or the year 0. It fails again on every retry.
      warnings.add('data_exception', code);
      return 'invalid_schema';
    }
    // The class only: driver messages can quote row values.
    warnings.add('event_failed', code ?? (error instanceof Error ? error.name : typeof error));
    return 'internal_error';
  }
}

function sqlState(error: unknown): string | undefined {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : undefined;
}

/** The most specific reason for an event that does not match its schema. */
function rejectionOf(input: unknown, error: z.ZodError): ReasonCode {
  if (!isRecord(input)) return 'invalid_schema';
  if (typeof input.event_type === 'string' && !(EVENT_TYPES as readonly string[]).includes(input.event_type)) return 'unknown_event_type';
  const failed = error.issues.map((issue) => issue.path.join('.'));
  const payload = isRecord(input.payload) ? input.payload : {};
  if (failed.includes('payload.identity_namespace') && payload.identity_namespace == null) return 'missing_identity_namespace';
  if (failed.includes('payload.external_subject_id') && payload.external_subject_id == null) return 'missing_external_subject_id';
  if (failed.includes('occurred_at')) return 'invalid_timestamp';
  return 'invalid_schema';
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
