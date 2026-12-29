import {
  type EventEnvelope, INGEST_MAX_BODY_BYTES, INGEST_MAX_EVENTS, type IngestBatchRequest, IngestBatchRequestSchema, type IngestEventResult,
  type ReasonCode,
} from '@waggle/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toBase64Url } from './bytes';
import { createEventBuilders } from './events';
import { createIngestClient, type EventOutcome, flushOutbox, type OutboxStore } from './ingest-client';
import { keyEntry, programConfig, randomKey, webCryptoHmac } from './testing/fixtures';
import { FULL_MANIFEST } from './testing/origin';

const NOW = Date.parse('2026-10-01T12:00:00.700Z');
const secret = randomKey();
const builders = createEventBuilders({ config: programConfig({ manifest: FULL_MANIFEST }), subjectKeys: { active_version: 'v1', keys: { v1: keyEntry() } } });

function events(count: number, sections: string[] = []): EventEnvelope[] {
  return Array.from({ length: count }, (_, index) =>
    builders.stageProgress({
      originUserId: `user-${index}`, occurredAt: new Date(NOW),
      payload: { stage_key: 'submitted', completed_section_keys: sections, last_active_at: '2026-10-01T11:00:00Z' },
    }),
  );
}

type Verdict = Partial<Pick<IngestEventResult, 'status' | 'reason_code' | 'retryable'>>;

/** Answers like core does, one verdict per event. */
function answer(status: number, verdict: (index: number) => Verdict = () => ({}), change: object = {}) {
  return (batch: IngestBatchRequest) => {
    const results = batch.events.map(({ event_id }, index) => ({ index, event_id, status: 'accepted', reason_code: 'ok', retryable: false, ...verdict(index) }));
    const summary = { accepted: 0, duplicate: 0, rejected: 0 };
    return Response.json({ batch_id: batch.batch_id, received_at: '2026-10-01T12:00:01Z', summary, results, ...change }, { status });
  };
}

function harness() {
  let now = NOW;
  let reply: (batch: IngestBatchRequest) => Response | Promise<Response> = answer(200);
  const requests: { url: string; init: RequestInit; headers: Headers; body: string }[] = [];
  const client = createIngestClient({
    baseUrl: 'https://core.example/', apiKey: 'ingest-key-for-tests', signingSecret: toBase64Url(secret), programKey: 'spring-launch',
    now: () => new Date(now),
    fetch: async (url, init = {}) => {
      const body = new TextDecoder().decode(init.body as Uint8Array);
      requests.push({ url: String(url), init, headers: new Headers(init.headers), body });
      return reply(JSON.parse(body) as IngestBatchRequest);
    },
  });
  return {
    client, requests,
    advance(ms: number) { now += ms; },
    sendWith(next: typeof reply, batch: EventEnvelope[] = events(2)) {
      reply = next;
      return client.send(batch);
    },
  };
}

const outcomes = (results: EventOutcome[]) => results.map(({ outcome, reason_code }) => [outcome, reason_code]);

afterEach(() => vi.restoreAllMocks());

describe('the request', () => {
  it('is a valid batch, signed over the timestamp and the exact body bytes', async () => {
    const { client, requests } = harness();
    const batch = events(3, ['caf\u00e9']);
    await client.send(batch);
    const { url, init, headers, body } = requests[0]!;
    expect(url).toBe('https://core.example/v1/ingest/events');
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', signal: expect.any(AbortSignal) });
    expect(headers.get('Authorization')).toBe('Bearer ingest-key-for-tests');
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(headers.get('X-Timestamp')).toBe('1790856000');

    const mac = await webCryptoHmac(secret, `1790856000.${body}`);
    const hex = Array.from(mac, (byte) => byte.toString(16).padStart(2, '0')).join('');
    expect(headers.get('X-Signature')).toBe(`v1=${hex}`);

    const parsed = IngestBatchRequestSchema.parse(JSON.parse(body));
    expect(parsed).toMatchObject({ schema_version: 1, program_key: 'spring-launch', sent_at: '2026-10-01T12:00:00.700Z' });
    expect(parsed.events).toEqual(batch);
  });

  it('gets a new batch id each time', async () => {
    const { requests, sendWith } = harness();
    await sendWith(answer(200));
    await sendWith(answer(200));
    const ids = requests.map(({ body }) => (JSON.parse(body) as IngestBatchRequest).batch_id);
    expect(new Set(ids).size).toBe(2);
  });

  it('is not sent without events', async () => {
    const { client, requests } = harness();
    expect(await client.send([])).toEqual({ results: [], retryAfterS: null });
    expect(requests).toEqual([]);
  });

  it.each([toBase64Url(randomKey()).slice(0, 42), toBase64Url(randomKey().slice(0, 31)), `${toBase64Url(randomKey())}=`, ''])(
    'needs a secret of exactly 32 bytes and does not repeat a bad one', (signingSecret) => {
      const create = () => createIngestClient({ baseUrl: 'https://core.example', apiKey: 'k', signingSecret, programKey: 'p', fetch, now: () => new Date() });
      expect(create).toThrow(new RangeError('signingSecret must be 32 bytes of unpadded base64url'));
    },
  );
});

describe('limits of one request', () => {
  it('takes the first 500 events and reports on those only', async () => {
    const { client, requests } = harness();
    const batch = events(INGEST_MAX_EVENTS + 1);
    const { results } = await client.send(batch);
    expect(results.map(({ event_id }) => event_id)).toEqual(batch.slice(0, INGEST_MAX_EVENTS).map(({ event_id }) => event_id));
    expect(IngestBatchRequestSchema.safeParse(JSON.parse(requests[0]!.body)).success).toBe(true);
  });

  it('stops before the body exceeds 2 MiB, counted in bytes', async () => {
    const { client, requests } = harness();
    const { results } = await client.send(events(3, ['\u00e9'.repeat(400_000)])); // 0.8 MB each, but half as many characters
    expect(results).toHaveLength(2);
    expect((requests[0]!.init.body as Uint8Array).length).toBeLessThanOrEqual(INGEST_MAX_BODY_BYTES);
  });

  it('fills the request up to the limit without going over it', async () => {
    const { client, requests } = harness();
    const batch = events(INGEST_MAX_EVENTS, ['x'.repeat(4000)]);
    const { results } = await client.send(batch);
    const size = (requests[0]!.init.body as Uint8Array).length;
    const next = JSON.stringify(batch[results.length]).length + 1;
    expect(results.length).toBeLessThan(INGEST_MAX_EVENTS);
    expect(size).toBeLessThanOrEqual(INGEST_MAX_BODY_BYTES);
    expect(size + next).toBeGreaterThan(INGEST_MAX_BODY_BYTES - 1);
  });

  it('gives up on one event that can never fit, instead of blocking the rest', async () => {
    const { client, requests } = harness();
    const [huge] = events(1, ['x'.repeat(INGEST_MAX_BODY_BYTES)]);
    expect(await client.send([huge!, ...events(1)])).toEqual({
      results: [{ event_id: huge!.event_id, outcome: 'dead', reason_code: 'payload_too_large' }], retryAfterS: null,
    });
    expect(requests).toEqual([]);
  });
});

describe('the answer', () => {
  it('settles each event by its own result', async () => {
    const verdicts: Verdict[] = [
      {},
      { status: 'duplicate', reason_code: 'duplicate_event' },
      { status: 'rejected', reason_code: 'internal_error', retryable: true },
      { status: 'rejected', reason_code: 'opted_out_subject' },
    ];
    const batch = events(4);
    const { results, retryAfterS } = await harness().sendWith(answer(207, (index) => verdicts[index]!), batch);
    expect(outcomes(results)).toEqual([['done', 'ok'], ['done', 'duplicate_event'], ['retry', 'internal_error'], ['dead', 'opted_out_subject']]);
    expect(results.map(({ event_id }) => event_id)).toEqual(batch.map(({ event_id }) => event_id));
    expect(retryAfterS).toBeNull();
  });

  it('is read on 422 as well', async () => {
    const rejected = answer(422, () => ({ status: 'rejected', reason_code: 'unknown_stage_key' }));
    expect(outcomes((await harness().sendWith(rejected)).results)).toEqual([['dead', 'unknown_stage_key'], ['dead', 'unknown_stage_key']]);
  });

  const retryAll: [string, ReasonCode | null][] = [['retry', null], ['retry', null]];

  it.each<[string, (batch: IngestBatchRequest) => Response | Promise<Response>]>([
    ...[400, 401, 403, 404, 413, 429, 500, 502, 503].map((status): [string, () => Response] => [String(status), () => Response.json({ error: {} }, { status })]),
    ['422 without results, such as an unknown program key', () => Response.json({ error: { code: 'unknown_program_key' } }, { status: 422 })],
    ['a body that is not JSON', () => new Response('<html>', { status: 200 })],
    ['a body outside the contract', answer(200, undefined, { extra: true })],
    ['the answer to another batch', answer(200, undefined, { batch_id: '01940000-0000-7000-8000-0000000000c1' })],
    ['a network failure', () => Promise.reject(new TypeError('network'))],
  ])('loses nothing on %s', async (_name, reply) => {
    expect(outcomes((await harness().sendWith(reply)).results)).toEqual(retryAll);
  });

  it('retries an event that the answer leaves out', async () => {
    const partial = (batch: IngestBatchRequest) => answer(200)({ ...batch, events: batch.events.slice(0, 1) });
    expect(outcomes((await harness().sendWith(partial)).results)).toEqual([['done', 'ok'], ['retry', null]]);
  });

  it('gives up when the timeout fires', async () => {
    const timeout = new AbortController();
    const spy = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal);
    const sent = harness().sendWith(() => new Promise((_resolve, reject) => timeout.signal.addEventListener('abort', () => reject(new Error('aborted')))));
    timeout.abort();
    expect(outcomes((await sent).results)).toEqual(retryAll);
    expect(spy).toHaveBeenCalledWith(30_000);
  });
});

describe('Retry-After', () => {
  const limited = (value: string) => () => new Response(null, { status: 429, headers: { 'Retry-After': value } });

  it.each([
    ['30', 30], ['0', 0], ['Thu, 01 Oct 2026 12:01:00 GMT', 60], ['Thu, 01 Oct 2026 11:00:00 GMT', 0], ['999999', 3600], ['soon', null],
  ])('%s means %j seconds', async (value, seconds) => {
    expect((await harness().sendWith(limited(value))).retryAfterS).toBe(seconds);
  });

  it('keeps the client quiet until it has passed', async () => {
    const { advance, client, requests, sendWith } = harness();
    await sendWith(limited('30'));
    advance(29_001);
    const paused = await sendWith(answer(200));
    expect([outcomes(paused.results), paused.retryAfterS]).toEqual([[['retry', null], ['retry', null]], 1]);
    expect(requests).toHaveLength(1);
    advance(999);
    expect(outcomes((await client.send(events(1))).results)).toEqual([['done', 'ok']]);
    expect(requests).toHaveLength(2);
  });
});

describe('flushOutbox', () => {
  function store(rows: EventEnvelope[]) {
    const limits: number[] = [];
    const settled: EventOutcome[][] = [];
    const outbox: OutboxStore = {
      pending: async (limit) => {
        limits.push(limit);
        return rows.slice(0, limit);
      },
      settle: async (results) => void settled.push(results),
    };
    return { outbox, limits, settled };
  }

  it('sends one batch in the order of the outbox and settles it', async () => {
    const { client, requests } = harness();
    const rows = events(INGEST_MAX_EVENTS + 20);
    const { outbox, limits, settled } = store(rows);
    const { results } = await flushOutbox(outbox, client);
    expect(requests).toHaveLength(1);
    expect(limits).toEqual([INGEST_MAX_EVENTS]);
    expect((JSON.parse(requests[0]!.body) as IngestBatchRequest).events).toEqual(rows.slice(0, INGEST_MAX_EVENTS));
    expect(settled).toEqual([results]);
  });

  it('does nothing with an empty outbox', async () => {
    const { client, requests } = harness();
    const { outbox, settled } = store([]);
    await flushOutbox(outbox, client);
    expect([requests, settled]).toEqual([[], []]);
  });
});
