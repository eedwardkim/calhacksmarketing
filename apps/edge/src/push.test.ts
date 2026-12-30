import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { QUEUE_RETRY_DELAYS_S } from '@waggle/contracts/constants';
import { type EdgeBatchItem, EdgeBatchRequestSchema, type IngestEventResult } from '@waggle/contracts/ingest';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { GOLDEN_NOW_MS, golden, HOST_ID, ORG_ID, PLACEMENT_ID, PROGRAM_ID, REF7 } from '../test/fixtures';
import type { PushBindings } from './bindings';
import { pushClicks } from './push';

const ENV: PushBindings = { CORE_INGEST_BASE_URL: 'https://app.example.invalid/', EDGE_INGEST_BEARER_TOKEN: 'synthetic-bearer', EDGE_INGEST_HMAC_SECRET: 'synthetic-hmac-secret' };
let logged: MockInstance<typeof console.error>;
let fetched: MockInstance<typeof fetch>;

beforeEach(() => {
  logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  fetched = vi.spyOn(globalThis, 'fetch');
});
afterEach(() => void vi.restoreAllMocks());

const eventId = (index: number) => `01940000-0000-7000-8000-${String(index).padStart(12, '0')}`;
const click = (index: number): EdgeBatchItem => ({
  event_id: eventId(index), org_id: ORG_ID, program_id: PROGRAM_ID, placement_ref_id: PLACEMENT_ID, host_id: HOST_ID, ref_code: REF7, click_id: golden.click_id, is_nurture: false,
  click_origin: 'edge_redirect', ref_integrity: 'signed_click', registry_status: 'verified', traffic_class: 'human', device_class: 'mobile', via_ref: null, carry: false,
  occurred_at: '2026-10-01T12:00:00.000Z',
});

function messagesOf(bodies: unknown[], attempts = 1) {
  return bodies.map((body) => ({ id: 'm', timestamp: new Date(0), body, attempts, ack: vi.fn(), retry: vi.fn() }));
}
type FakeMessage = ReturnType<typeof messagesOf>[number];
const push = (messages: FakeMessage[], env = ENV) => pushClicks(messages as unknown as Message<unknown>[], env, () => GOLDEN_NOW_MS);
const outcomes = (messages: FakeMessage[]) =>
  messages.map(({ ack, retry }) => (ack.mock.calls.length + retry.mock.calls.length !== 1 ? 'unsettled' : ack.mock.calls.length === 1 ? 'ack' : (retry.mock.calls[0]?.[0] as QueueRetryOptions).delaySeconds));

const sent = () => {
  const [url, init] = fetched.mock.calls[0] ?? [];
  return { url: String(url), init, headers: new Headers(init?.headers), body: init?.body as Uint8Array };
};
type Verdict = Pick<IngestEventResult, 'status' | 'reason_code' | 'retryable'>;
const ACCEPTED: Verdict = { status: 'accepted', reason_code: 'ok', retryable: false };
const DUPLICATE: Verdict = { status: 'duplicate', reason_code: 'duplicate_event', retryable: false };
const REFUSED: Verdict = { status: 'rejected', reason_code: 'invalid_schema', retryable: false };
const TRY_AGAIN: Verdict = { ...REFUSED, retryable: true };

function coreAnswers(status: number, verdicts: Verdict[], headers?: Record<string, string>) {
  fetched.mockImplementation(async (_url, init) => {
    const { events } = EdgeBatchRequestSchema.parse(JSON.parse(new TextDecoder().decode(init?.body as Uint8Array)));
    const results = verdicts.map((verdict, index) => ({ index, event_id: events[index]?.event_id ?? '', ...verdict }));
    const count = (wanted: string) => verdicts.filter((verdict) => verdict.status === wanted).length;
    const batchId = new Headers(init?.headers).get('X-Batch-Id');
    return Response.json({
      batch_id: batchId, received_at: '2026-10-01T12:00:01Z', summary: { accepted: count('accepted'), duplicate: count('duplicate'), rejected: count('rejected') }, results,
    }, { status, ...(headers && { headers }) });
  });
}

describe('the push request', () => {
  it('is signed at push time over timestamp, batch id and the exact bytes', async () => {
    coreAnswers(200, [ACCEPTED, ACCEPTED]);
    const messages = messagesOf([click(1), click(2)]);
    await push(messages);
    const { url, init, headers, body } = sent();
    expect(url).toBe('https://app.example.invalid/api/ingest/edge');
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual' });
    expect(headers.get('Authorization')).toBe('Bearer synthetic-bearer');
    expect(headers.get('X-Timestamp')).toBe(String(GOLDEN_NOW_MS / 1000));
    expect(headers.get('X-Batch-Id')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const expected = hmac.create(sha256, utf8ToBytes(ENV.EDGE_INGEST_HMAC_SECRET)).update(utf8ToBytes(`${headers.get('X-Timestamp')}.${headers.get('X-Batch-Id')}.`)).update(body).digest();
    expect(headers.get('X-Signature')).toBe(`v1=${bytesToHex(expected)}`);
    expect(JSON.parse(new TextDecoder().decode(body))).toEqual({ events: [click(1), click(2)] });
    expect(outcomes(messages)).toEqual(['ack', 'ack']);
  });

  it('gives up after 30 seconds', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    coreAnswers(200, [ACCEPTED]);
    await push(messagesOf([click(1)]));
    expect(timeout).toHaveBeenCalledExactlyOnceWith(30_000);
    expect(sent().init?.signal).toBe(timeout.mock.results[0]?.value);
  });

  it('is not sent for an empty batch', async () => {
    await push([]);
    expect(fetched).not.toHaveBeenCalled();
  });

  it.each([undefined, '', 'app.example.invalid', 'http://app.example.invalid'])('is not sent to the base URL %o', async (base) => {
    const messages = messagesOf([click(1)]);
    await push(messages, { ...ENV, CORE_INGEST_BASE_URL: base as string });
    expect(fetched).not.toHaveBeenCalled();
    expect(outcomes(messages)).toEqual([30]);
  });
});

describe('settling messages', () => {
  it('retries only what the core marks as retryable in a 207', async () => {
    coreAnswers(207, [ACCEPTED, DUPLICATE, REFUSED, TRY_AGAIN]);
    const messages = messagesOf([1, 2, 3, 4].map(click));
    await push(messages);
    expect(outcomes(messages)).toEqual(['ack', 'ack', 'ack', 30]);
    expect(logged.mock.calls.flat().join()).toContain('{"invalid_schema":1}');
  });

  it('does not resend a batch that was refused as a whole with a result per event', async () => {
    coreAnswers(422, [REFUSED, REFUSED]);
    const messages = messagesOf([1, 2].map(click));
    await push(messages);
    expect(outcomes(messages)).toEqual(['ack', 'ack']);
  });

  it('retries an event the answer does not mention', async () => {
    coreAnswers(207, [ACCEPTED]);
    const messages = messagesOf([1, 2].map(click));
    await push(messages);
    expect(outcomes(messages)).toEqual(['ack', 30]);
  });

  it('waits 30, 60, 180, 420 and 900 seconds, 26.5 minutes in all', async () => {
    fetched.mockImplementation(async () => new Response(null, { status: 503 }));
    const waits: unknown[] = [];
    for (const attempts of [1, 2, 3, 4, 5]) {
      const messages = messagesOf([click(1)], attempts);
      await push(messages);
      waits.push(...outcomes(messages));
    }
    expect(waits).toEqual([...QUEUE_RETRY_DELAYS_S]);
    expect(waits.reduce<number>((sum, wait) => sum + Number(wait), 0)).toBe(1590);
  });

  it.each([
    ['5', 30],
    ['300', 300],
    ['86400', 900],
    ['Wed, 21 Oct 2026 07:28:00 GMT', 30],
  ])('after a 429 with Retry-After %s waits %i s', async (retryAfter, wait) => {
    fetched.mockImplementation(async () => new Response(null, { status: 429, headers: { 'Retry-After': retryAfter } }));
    const messages = messagesOf([1, 2].map(click));
    await push(messages);
    expect(outcomes(messages)).toEqual([wait, wait]);
  });

  it.each([
    ['a server error', async () => new Response('oops', { status: 500 })],
    ['a refused credential', async () => new Response(null, { status: 401 })],
    ['a redirect', async () => new Response(null, { status: 307, headers: { Location: 'https://other.example.invalid/' } })],
    ['a page instead of JSON', async () => new Response('<!doctype html>', { status: 200 })],
    ['an answer to another batch', async () => Response.json({ batch_id: eventId(9), received_at: '2026-10-01T12:00:01Z', summary: { accepted: 1, duplicate: 0, rejected: 0 }, results: [] })],
    ['a network failure', async () => { throw new TypeError('secret detail'); }],
  ])('keeps every event after %s', async (_name, answer) => {
    fetched.mockImplementation(answer);
    const messages = messagesOf([1, 2].map(click), 2);
    await push(messages);
    expect(outcomes(messages)).toEqual([60, 60]);
    const log = logged.mock.calls.flat().join();
    expect(log).toContain('ALERT');
    for (const secret of ['secret detail', ENV.EDGE_INGEST_BEARER_TOKEN, ENV.EDGE_INGEST_HMAC_SECRET]) expect(log).not.toContain(secret);
  });

  it('sets a malformed event aside instead of letting it spoil the batch', async () => {
    coreAnswers(200, [ACCEPTED]);
    const messages = messagesOf([{ ...click(1), carry: true }, click(2)]);
    await push(messages);
    expect(outcomes(messages)).toEqual([30, 'ack']);
    expect(JSON.parse(new TextDecoder().decode(sent().body)).events).toHaveLength(1);
  });
});
