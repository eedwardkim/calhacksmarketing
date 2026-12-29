import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, concatBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import {
  type EventEnvelope,
  INGEST_MAX_BODY_BYTES,
  INGEST_MAX_EVENTS,
  type IngestBatchRequest,
  IngestBatchResponseSchema,
  type IngestEventResult,
  type ReasonCode,
} from '@waggle/contracts';
import { v7 as uuidv7 } from 'uuid';
import { fromBase64Url } from './bytes';
import { unixSeconds } from './keys';

// Delivers the origin's outbox to POST /v1/ingest/events (V3 §4.1).

const SECRET_BYTES = 32;
const SEND_TIMEOUT_MS = 30_000;
// A wrong Retry-After must not keep the outbox shut for days.
const MAX_RETRY_AFTER_S = 3600;

export interface EventOutcome {
  event_id: string;
  /** `dead` is final: core refused this event and will always refuse it. */
  outcome: 'done' | 'retry' | 'dead';
  /** Null when core gave no answer for this event. */
  reason_code: ReasonCode | null;
}

export interface SendResult {
  /** In the order of the events. Shorter than the input when not all of it fits into one request. */
  results: EventOutcome[];
  /** How long core asks to wait. Until then send() answers `retry` by itself. */
  retryAfterS: number | null;
}

export interface IngestClientDeps {
  baseUrl: string;
  /** An ingest-scoped API key. */
  apiKey: string;
  /** The key's signing secret: 32 bytes as unpadded base64url. */
  signingSecret: string;
  programKey: string;
  fetch: typeof fetch;
  now: () => Date;
}

export interface IngestClient {
  /** Never throws for a failed delivery. Sends at most one request. */
  send(events: readonly EventEnvelope[]): Promise<SendResult>;
}

export function createIngestClient(deps: IngestClientDeps): IngestClient {
  // Destructured because the platform's fetch throws when it is called as a method of another object.
  const { fetch, now, programKey } = deps;
  const url = `${deps.baseUrl.replace(/\/+$/, '')}/v1/ingest/events`;
  const secret = decodeSecret(deps.signingSecret);
  let pausedUntilMs = 0;

  async function post(body: Uint8Array<ArrayBuffer>, sentAt: Date): Promise<Response> {
    const timestamp = String(unixSeconds(sentAt));
    const signature = bytesToHex(hmac(sha256, secret, concatBytes(utf8ToBytes(`${timestamp}.`), body)));
    return fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${deps.apiKey}`,
        'X-Timestamp': timestamp,
        'X-Signature': `v1=${signature}`,
      },
      body,
      redirect: 'error', // the bearer key goes to this host only
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
  }

  return {
    async send(events) {
      const sentAt = now();
      const batch = createBatch(programKey, events, sentAt);
      if (batch.events.length === 0) return { results: events.slice(0, 1).map(tooLarge), retryAfterS: null };
      const retryAll = (retryAfterS: number | null): SendResult => ({ results: batch.events.map(undelivered), retryAfterS });
      if (sentAt.getTime() < pausedUntilMs) return retryAll(Math.ceil((pausedUntilMs - sentAt.getTime()) / 1000));

      try {
        const response = await post(utf8ToBytes(JSON.stringify(batch)), sentAt);
        const answer = await readAnswer(response, batch.batch_id);
        if (answer) return { results: batch.events.map((event, index) => outcomeOf(event, answer.get(index))), retryAfterS: null };
        // Everything else says something about the key, the clock or the server and nothing about the events.
        const retryAfterS = retryAfterOf(response, sentAt);
        if (retryAfterS !== null) pausedUntilMs = sentAt.getTime() + retryAfterS * 1000;
        return retryAll(retryAfterS);
      } catch {
        return retryAll(null); // network failure or timeout: core deduplicates whatever did arrive
      }
    },
  };
}

/** The text encodes the key. Signing with the text itself would fail in core with nothing but a 401. */
function decodeSecret(signingSecret: string): Uint8Array {
  const secret = fromBase64Url(signingSecret);
  if (secret?.length !== SECRET_BYTES) throw new RangeError('signingSecret must be 32 bytes of unpadded base64url');
  return secret;
}

/** The longest run of leading events within both limits of one request. */
function createBatch(programKey: string, events: readonly EventEnvelope[], sentAt: Date): IngestBatchRequest {
  const batch: IngestBatchRequest = {
    schema_version: 1,
    program_key: programKey,
    batch_id: uuidv7(),
    sent_at: sentAt.toISOString(),
    events: [],
  };
  let bytes = byteLength(batch);
  for (const event of events.slice(0, INGEST_MAX_EVENTS)) {
    bytes += byteLength(event) + 1; // the comma
    if (bytes > INGEST_MAX_BODY_BYTES) break;
    batch.events.push(event);
  }
  return batch;
}

function byteLength(value: unknown): number {
  return utf8ToBytes(JSON.stringify(value)).length;
}

/** The results by index, or null when the response does not answer this batch event by event. */
async function readAnswer(response: Response, batchId: string): Promise<Map<number, IngestEventResult> | null> {
  if (![200, 207, 422].includes(response.status)) return null;
  const parsed = IngestBatchResponseSchema.safeParse(await response.json());
  if (!parsed.success || parsed.data.batch_id !== batchId) return null;
  return new Map(parsed.data.results.map((result) => [result.index, result]));
}

function outcomeOf(event: EventEnvelope, result: IngestEventResult | undefined): EventOutcome {
  if (!result) return undelivered(event);
  const outcome = result.status !== 'rejected' ? 'done' : result.retryable ? 'retry' : 'dead';
  return { event_id: event.event_id, outcome, reason_code: result.reason_code };
}

function undelivered({ event_id }: EventEnvelope): EventOutcome {
  return { event_id, outcome: 'retry', reason_code: null };
}

/** An event that exceeds the limit on its own would otherwise block everything behind it. */
function tooLarge({ event_id }: EventEnvelope): EventOutcome {
  return { event_id, outcome: 'dead', reason_code: 'payload_too_large' };
}

/** Seconds or an HTTP date (RFC 9110 §10.2.3). */
function retryAfterOf(response: Response, now: Date): number | null {
  const value = response.headers.get('Retry-After')?.trim();
  if (!value) return null;
  const seconds = /^\d+$/.test(value) ? Number(value) : (Date.parse(value) - now.getTime()) / 1000;
  return Number.isNaN(seconds) ? null : Math.min(Math.max(Math.ceil(seconds), 0), MAX_RETRY_AFTER_S);
}

export interface OutboxStore {
  /** Undelivered events, oldest first. */
  pending(limit: number): Promise<EventEnvelope[]>;
  settle(results: EventOutcome[]): Promise<void>;
}

/** Sends one batch. Call it on a timer, and again at once while it still delivers something. */
export async function flushOutbox(store: OutboxStore, client: IngestClient): Promise<SendResult> {
  const events = await store.pending(INGEST_MAX_EVENTS);
  const sent = await client.send(events);
  if (sent.results.length > 0) await store.settle(sent.results);
  return sent;
}
