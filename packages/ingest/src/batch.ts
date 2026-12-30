import type { EdgeAuthContext, IngestAuthContext } from '@waggle/contracts/domain';
import type { ReasonCode } from '@waggle/contracts/enums';
import type { IngestBatchResponse, IngestBatchShell, IngestEventResult } from '@waggle/contracts/ingest';
import type { Database } from '@waggle/db';
import type { Kysely } from 'kysely';
import { countUnknownRefs, ingestEdgeItem } from './edge';
import { isRecord, processEvent } from './process-event';
import { type IngestEnv, loadBatchScope } from './scope';
import { Warnings } from './warnings';

/** After this many unexpected failures in a row the database is assumed to be down. */
const MAX_CONSECUTIVE_FAILURES = 3;

/**
 * Processes a batch whose envelope is valid and whose events are not parsed yet. Every event succeeds or
 * fails alone (V3 §4.1). Throws IngestRequestError when the key may not write to the program at all.
 */
export async function ingestEventBatch(
  deps: { db: Kysely<Database>; env: IngestEnv },
  ctx: IngestAuthContext,
  batch: IngestBatchShell,
): Promise<IngestBatchResponse> {
  const warnings = new Warnings();
  const scope = await loadBatchScope(deps, ctx, batch, warnings);
  // In order: a later event may depend on an earlier one, such as progress on a stage entered in this batch.
  const reasons = await runInOrder(batch.events, (event) => processEvent(deps.db, scope, event));
  warnings.flush('events');
  return toResponse(batch.batch_id, ctx.receivedAt, batch.events, reasons);
}

/** Processes the unparsed items of an edge push. They belong to many tenants, or to none (V3 §4.2). */
export async function ingestEdgeItems(
  db: Kysely<Database>,
  ctx: EdgeAuthContext,
  items: readonly unknown[],
): Promise<IngestBatchResponse> {
  const warnings = new Warnings();
  const unknown = await countUnknownRefs(db, items, new Date(ctx.receivedAt), warnings);
  const reasons = await runInOrder(items, async (item, index) => unknown.get(index) ?? ingestEdgeItem(db, ctx, item, warnings));
  warnings.flush('edge');
  return toResponse(ctx.batchId, ctx.receivedAt, items, reasons);
}

async function runInOrder(inputs: readonly unknown[], run: (input: unknown, index: number) => Promise<ReasonCode>): Promise<ReasonCode[]> {
  const reasons: ReasonCode[] = [];
  let failures = 0;
  for (const [index, input] of inputs.entries()) {
    // Each attempt can take a full connection timeout. The sender retries the rest anyway.
    const reason = failures >= MAX_CONSECUTIVE_FAILURES ? 'internal_error' : await run(input, index);
    failures = reason === 'internal_error' ? failures + 1 : 0;
    reasons.push(reason);
  }
  return reasons;
}

function toResponse(batchId: string, receivedAt: string, inputs: readonly unknown[], reasons: readonly ReasonCode[]): IngestBatchResponse {
  const results = reasons.map((reason, index): IngestEventResult => ({
    index,
    event_id: eventIdOf(inputs[index]),
    status: reason === 'ok' ? 'accepted' : reason === 'duplicate_event' ? 'duplicate' : 'rejected',
    reason_code: reason,
    retryable: reason === 'internal_error',
  }));
  const count = (status: IngestEventResult['status']) => results.filter((result) => result.status === status).length;
  return {
    batch_id: batchId,
    received_at: receivedAt,
    summary: { accepted: count('accepted'), duplicate: count('duplicate'), rejected: count('rejected') },
    results,
  };
}

function eventIdOf(input: unknown): string {
  const eventId = isRecord(input) ? input.event_id : undefined;
  return typeof eventId === 'string' && eventId.length <= 128 ? eventId : '';
}

/** 200 when nothing was rejected, 422 or 503 when everything was, 207 in between (V3 §4.1). */
export function batchHttpStatus(response: Pick<IngestBatchResponse, 'results'>): 200 | 207 | 422 | 503 {
  const rejected = response.results.filter((result) => result.status === 'rejected');
  if (rejected.length === 0) return 200;
  if (rejected.length < response.results.length) return 207;
  if (rejected.every((result) => result.retryable)) return 503;
  return rejected.some((result) => result.retryable) ? 207 : 422;
}
