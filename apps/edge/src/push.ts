import { QUEUE_FETCH_TIMEOUT_S, QUEUE_RETRY_DELAYS_S } from '@waggle/contracts/constants';
import { type EdgeBatchItem, EdgeBatchItemSchema, type IngestBatchResponse, IngestBatchResponseSchema } from '@waggle/contracts/ingest';
import { v7 as uuidv7 } from 'uuid';
import type { PushBindings } from './bindings';

type ClickMessage = Message<unknown>;

const INGEST_PATH = '/api/ingest/edge';
/** The core answers these with one result per event. A batch it rejects as a whole comes back as 422. */
const SETTLED_STATUSES: ReadonlySet<number> = new Set([200, 207, 422]);
const MAX_RETRY_DELAY_S = Math.max(...QUEUE_RETRY_DELAYS_S);

/**
 * Pushes one batch of clicks to the core (V3 §4.2). Every message is settled here: the core dedupes by
 * event id, so whatever it did not clearly take or refuse goes back to the queue, and after the last retry
 * to the dead-letter queue.
 */
export async function pushClicks(messages: readonly ClickMessage[], env: PushBindings, now: () => number = Date.now): Promise<void> {
  const sendable: { message: ClickMessage; item: EdgeBatchItem }[] = [];
  for (const message of messages) {
    const parsed = EdgeBatchItemSchema.safeParse(message.body);
    if (parsed.success) sendable.push({ message, item: parsed.data });
    // One malformed event would make the core refuse its whole batch. The replay job quarantines it instead.
    else retry(message);
  }
  if (sendable.length < messages.length) console.error(`[edge] ALERT ${messages.length - sendable.length} queued events do not match the contract`);
  if (sendable.length === 0) return;

  const outcome = await post(sendable.map(({ item }) => item), env, now);
  if (outcome.response === null) {
    console.error(`[edge] ALERT push of ${sendable.length} events failed: ${outcome.reason}`);
    for (const { message } of sendable) retry(message, outcome.retryAfterS);
    return;
  }

  const results = new Map(outcome.response.results.map((result) => [result.index, result]));
  const refused = new Map<string, number>();
  sendable.forEach(({ message, item }, index) => {
    const result = results.get(index);
    // Without a result of its own, an event may never have been read.
    if (result?.event_id !== item.event_id || (result.status === 'rejected' && result.retryable)) return retry(message, outcome.retryAfterS);
    if (result.status === 'rejected') refused.set(result.reason_code, (refused.get(result.reason_code) ?? 0) + 1);
    message.ack();
  });
  if (refused.size > 0) console.error(`[edge] ALERT the core refused events for good: ${JSON.stringify(Object.fromEntries(refused))}`);
}

/** Attempt 1 waits 30 s and attempt 5 waits 900 s, 26.5 minutes in all. Longer only if the core asks for it. */
function retry(message: ClickMessage, retryAfterS = 0): void {
  const step = Math.min(message.attempts, QUEUE_RETRY_DELAYS_S.length) - 1;
  const delay = QUEUE_RETRY_DELAYS_S[Math.max(step, 0)] ?? MAX_RETRY_DELAY_S;
  message.retry({ delaySeconds: Math.max(delay, Math.min(retryAfterS, MAX_RETRY_DELAY_S)) });
}

type Outcome =
  | { response: IngestBatchResponse; retryAfterS: number }
  | { response: null; retryAfterS: number; reason: string };

async function post(events: EdgeBatchItem[], env: PushBindings, now: () => number): Promise<Outcome> {
  const failed = (reason: string, retryAfterS = 0): Outcome => ({ response: null, retryAfterS, reason });
  try {
    const url = ingestUrl(env.CORE_INGEST_BASE_URL);
    if (url === null) return failed('CORE_INGEST_BASE_URL is missing or not https');
    const body = new TextEncoder().encode(JSON.stringify({ events }));
    const batchId = uuidv7();
    const timestamp = String(Math.floor(now() / 1000));
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.EDGE_INGEST_BEARER_TOKEN}`,
        'Content-Type': 'application/json',
        'X-Timestamp': timestamp,
        'X-Batch-Id': batchId,
        'X-Signature': `v1=${await signPush(env.EDGE_INGEST_HMAC_SECRET, timestamp, batchId, body)}`,
      },
      body,
      // Following a redirect would hand the bearer token to another address.
      redirect: 'manual',
      signal: AbortSignal.timeout(QUEUE_FETCH_TIMEOUT_S * 1000),
    });
    const retryAfterS = secondsOf(response.headers.get('Retry-After'));
    if (!SETTLED_STATUSES.has(response.status)) {
      await response.body?.cancel();
      return failed(`HTTP ${response.status}`, retryAfterS);
    }
    const parsed = IngestBatchResponseSchema.safeParse(await response.json());
    if (!parsed.success || parsed.data.batch_id.toLowerCase() !== batchId) return failed(`HTTP ${response.status} without a valid result list`, retryAfterS);
    return { response: parsed.data, retryAfterS };
  } catch (error) {
    // The class only: a message could quote the request.
    return failed(error instanceof Error ? error.name : typeof error);
  }
}

/** HMAC-SHA256 over `timestamp.batchId.rawBody`, computed when the batch leaves and not at click time. */
export async function signPush(secret: string, timestamp: string, batchId: string, body: Uint8Array): Promise<string> {
  const encoder = new TextEncoder();
  const prefix = encoder.encode(`${timestamp}.${batchId}.`);
  const input = new Uint8Array(prefix.length + body.length);
  input.set(prefix);
  input.set(body, prefix.length);
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, input);
  return Array.from(new Uint8Array(mac), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Plain http is for a core on the same machine, as in local development. */
function ingestUrl(base: string | undefined): URL | null {
  if (!base || !URL.canParse(base)) return null;
  const url = new URL(base);
  const isLoopback = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !isLoopback) return null;
  url.pathname = `${url.pathname.replace(/\/+$/, '')}${INGEST_PATH}`;
  return url;
}

function secondsOf(retryAfter: string | null): number {
  return retryAfter !== null && /^\d{1,6}$/.test(retryAfter) ? Number(retryAfter) : 0;
}
