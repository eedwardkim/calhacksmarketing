import { createHmac, randomBytes } from 'node:crypto';
import { EDGE_INGEST_MAX_BODY_BYTES } from '@waggle/contracts/constants';
import { createIngestHarness, type IngestHarness, loadTenant, NOON } from '@waggle/ingest/testing/harness';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { v7 as uuidv7 } from 'uuid';
import { createEdgeIngestHandler } from './handler';

const demo = loadTenant('org_hive_demo');
const HOST = '01940000-0000-7000-8003-0000000000aa';
const NOW = new Date('2026-10-01T12:00:30.000Z');
const env = { EDGE_INGEST_BEARER_TOKEN: randomBytes(24).toString('hex'), EDGE_INGEST_HMAC_SECRET: randomBytes(32).toString('base64') };
let h: IngestHarness;
let post: (request: Request) => Promise<Response>;

beforeAll(async () => {
  h = await createIngestHarness(inject('templateDatabase'), [demo]);
  post = createEdgeIngestHandler(() => ({ db: h.db, env, now: () => NOW }));
});
afterAll(() => h.close());

const click = (over: Record<string, unknown> = {}) => ({
  event_id: uuidv7(), org_id: demo.orgId, program_id: demo.programId, host_id: HOST, placement_ref_id: demo.placementId, ref_code: demo.refCode,
  click_id: randomBytes(6).toString('hex'), is_nurture: false, click_origin: 'edge_redirect', ref_integrity: 'signed_click', registry_status: 'verified',
  traffic_class: 'human', device_class: 'mobile', via_ref: null, carry: false, occurred_at: NOON, ...over,
});
const miss = () => click({ org_id: null, program_id: null, placement_ref_id: null, click_id: null, ref_integrity: null, registry_status: 'unverified' });

interface PushOptions { token?: string; secret?: string; timestamp?: string; batchId?: string | null; signedBatchId?: string }
function push(body: unknown, options: PushOptions = {}): Request {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  const timestamp = options.timestamp ?? String(Math.floor(NOW.getTime() / 1000));
  const batchId = options.batchId === undefined ? uuidv7() : options.batchId;
  const mac = createHmac('sha256', options.secret ?? env.EDGE_INGEST_HMAC_SECRET).update(`${timestamp}.${options.signedBatchId ?? batchId}.${text}`).digest('hex');
  const headers: Record<string, string> = { authorization: `Bearer ${options.token ?? env.EDGE_INGEST_BEARER_TOKEN}`, 'x-timestamp': timestamp, 'x-signature': `v1=${mac}` };
  if (batchId !== null) headers['x-batch-id'] = batchId;
  return new Request('https://app.example.invalid/api/ingest/edge', { method: 'POST', headers, body: text });
}
const statusOf = async (request: Request) => (await post(request)).status;
const clicks = async () => (await h.sql(demo.orgId, 'select coalesce(sum(edge_clicks), 0)::int as n from rollup_daily'))[0]?.n;

describe('POST /api/ingest/edge', () => {
  it('takes the batch id from the signed header and counts hits and misses', async () => {
    const batchId = uuidv7();
    const response = await post(push({ events: [click(), miss(), miss()] }, { batchId }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ batch_id: batchId, summary: { accepted: 3, duplicate: 0, rejected: 0 } });
    expect(await clicks()).toBe(1);
    expect(await h.sql(demo.orgId, 'select host_id, day::text, hit_count::int from edge_unknown_ref_daily')).toEqual([{ host_id: HOST, day: '2026-10-01', hit_count: 2 }]);
  });

  it('answers 401 unless the token, the time and the signature over time, batch id and body are right', async () => {
    const body = { events: [click()] };
    const before = await clicks();
    const at = Math.floor(NOW.getTime() / 1000);
    for (const [name, options] of Object.entries<PushOptions>({
      token: { token: randomBytes(24).toString('hex') }, shortToken: { token: env.EDGE_INGEST_BEARER_TOKEN.slice(0, -1) }, secret: { secret: 'other' },
      batchId: { signedBatchId: uuidv7() }, old: { timestamp: String(at - 301) }, future: { timestamp: String(at + 302) },
    })) expect(await statusOf(push(body, options)), name).toBe(401);
    // Swapping the body under a valid signature.
    const valid = push(body);
    expect(await statusOf(new Request(valid.url, { method: 'POST', headers: valid.headers, body: JSON.stringify({ events: [click(), click()] }) }))).toBe(401);
    expect(await clicks()).toBe(before);
  });

  it('accepts exactly { events: [...] } and a UUIDv7 batch id', async () => {
    expect(await statusOf(push({ events: [click()] }, { batchId: null }))).toBe(400);
    expect(await statusOf(push({ events: [click()] }, { batchId: 'batch-1' }))).toBe(400);
    expect(await statusOf(push({ batch_id: uuidv7(), events: [click()] }))).toBe(400);
    expect(await statusOf(push([click()]))).toBe(400);
    expect(await statusOf(push('{'))).toBe(400);
    expect(await statusOf(push({ events: [] }))).toBe(422);
    expect(await statusOf(push({ events: Array.from({ length: 101 }, () => click()) }))).toBe(422);
    expect(await statusOf(push('x'.repeat(EDGE_INGEST_MAX_BODY_BYTES + 1)))).toBe(413);
  });

  it('settles bad clicks with 207, so that the queue does not deliver them forever', async () => {
    expect(await statusOf(push({ events: [click(), { nonsense: true }] }))).toBe(207);
    expect(await statusOf(push({ events: [{ nonsense: true }] }))).toBe(207);
  });
});
