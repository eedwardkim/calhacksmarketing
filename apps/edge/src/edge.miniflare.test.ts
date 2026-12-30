import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { EdgeBatchRequestSchema } from '@waggle/contracts/ingest';
import { decodeSignedRef } from '@waggle/contracts/ref-codec';
import type { Miniflare } from 'miniflare';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BAD_PAD, bindingValue, HOST_KEY, HOSTNAME, LANDING, linkEntries, ORG_ID, REF7, retiredValue, scheduleTo, STATE_KEY, stateValue,
} from '../test/fixtures';
import { BEARER, type FakeCore, HMAC_SECRET, type PushRequest, startEdge } from '../test/miniflare';

// The real Workers in workerd. One retry would already wait 30 seconds, so a failed push is dead-lettered at once here.
let edge: Miniflare;
let pushes: PushRequest[] = [];
let core: FakeCore;

const eventsOf = (push: PushRequest) => EdgeBatchRequestSchema.parse(JSON.parse(new TextDecoder().decode(push.body))).events;
const allEvents = () => pushes.flatMap(eventsOf);
const acceptAll: FakeCore = (push) => {
  const results = eventsOf(push).map(({ event_id }, index) => ({ index, event_id, status: 'accepted', reason_code: 'ok', retryable: false }));
  return { status: 200, body: { batch_id: push.headers.get('X-Batch-Id'), received_at: new Date().toISOString(), summary: { accepted: results.length, duplicate: 0, rejected: 0 }, results } };
};

const visit = (path: string, init: { method?: string; headers?: Record<string, string> } = {}, hostname = HOSTNAME) =>
  edge.dispatchFetch(`https://${hostname}${path}`, { redirect: 'manual', ...init });

/** KV caches reads for 30 seconds, so every test uses a host name of its own. */
async function publish(hostname: string, entries = linkEntries()): Promise<void> {
  const links = await edge.getKVNamespace('LINKS', 'waggle-edge');
  for (const [key, value] of entries) await links.put(key === HOST_KEY ? `h:${hostname}` : key, value);
}

beforeAll(async () => {
  edge = await startEdge((push) => (pushes.push(push), core(push)), { maxRetries: 0 });
  await edge.ready;
}, 60_000);
afterAll(() => edge?.dispose());
beforeEach(() => {
  pushes = [];
  core = acceptAll;
});

describe('edge workers in workerd', { timeout: 30_000 }, () => {
  it('sends a click from the short link to the landing page and on to the core', async () => {
    await publish(HOSTNAME);
    const response = await visit(`/${REF7}?via=${REF7}`, { headers: { 'CF-Connecting-IP': '192.0.2.44' } });
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get('Location') ?? '');
    expect(`${location.origin}${location.pathname}`).toBe(LANDING);
    expect(location.pathname).not.toMatch(/^\/r\//);
    expect(location.searchParams.get('via')).toBe(REF7);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(response.headers.get('Set-Cookie')).toBeNull();

    const skipped = [await visit(`/${REF7}`, { method: 'HEAD' }), await visit(`/${REF7}`, { headers: { 'Sec-Purpose': 'prefetch' } })];
    expect(skipped.map(({ status }) => status)).toEqual([302, 302]);
    const missing = await visit('/no-such-link');
    expect(missing.status).toBe(404);
    expect(await missing.text()).toContain('This link is not available');
    expect((await visit(`/${BAD_PAD}`)).status).toBe(404);

    await vi.waitFor(() => expect(allEvents()).toHaveLength(3), { timeout: 10_000 });
    const [known, unknown, broken] = allEvents();
    const decoded = decodeSignedRef(location.searchParams.get('ref') ?? '');
    expect(known).toMatchObject({ org_id: ORG_ID, ref_code: REF7, via_ref: REF7, carry: false, click_origin: 'edge_redirect', click_id: decoded.ok && decoded.clickId });
    expect(unknown).toMatchObject({ org_id: null, program_id: null, placement_ref_id: null, click_id: null, ref_integrity: null, ref_code: 'no-such-link' });
    expect(broken).toMatchObject({ org_id: null, ref_code: BAD_PAD });

    for (const { url, headers, body } of pushes) {
      expect(url).toBe('https://app.example.invalid/api/ingest/edge');
      expect(headers.get('Authorization')).toBe(`Bearer ${BEARER}`);
      const mac = hmac.create(sha256, utf8ToBytes(HMAC_SECRET)).update(utf8ToBytes(`${headers.get('X-Timestamp')}.${headers.get('X-Batch-Id')}.`)).update(body).digest();
      expect(headers.get('X-Signature')).toBe(`v1=${bytesToHex(mac)}`);
      expect(new TextDecoder().decode(body)).not.toContain('192.0.2.44');
    }
  });

  it('moves every link of a program with one write', async () => {
    const schedule = { ...scheduleTo(LANDING), closed: { destination_url: 'https://www.example.invalid/closed' } };
    const target = async () => new URL((await visit(`/${REF7}`, {}, 'flip.example.invalid')).headers.get('Location') ?? '').pathname;
    await publish('flip.example.invalid', linkEntries(bindingValue({ schedule })));
    expect(await target()).toBe('/apply');
    const links = await edge.getKVNamespace('LINKS', 'waggle-edge');
    await links.put(STATE_KEY, JSON.stringify(stateValue({ v: 2, state: 'closed' })));
    await vi.waitFor(async () => expect(await target()).toBe('/closed'), { timeout: 5_000 });
  });

  it('puts retirement before a signature', async () => {
    await publish(HOSTNAME);
    const ref = new URL((await visit(`/${REF7}`)).headers.get('Location') ?? '').searchParams.get('ref');
    expect((await visit(`/${ref}`)).status).toBe(302);
    await publish(HOSTNAME, linkEntries(retiredValue()));
    await vi.waitFor(async () => expect((await visit(`/${ref}`)).status).toBe(404), { timeout: 5_000 });
  });

  it('hands clicks to the dead-letter Worker when the core is down, and never touches a shard again', async () => {
    core = () => ({ status: 503 });
    await publish(HOSTNAME);
    const bucket = await edge.getR2Bucket('DLQ_SHARDS', 'waggle-edge-dlq');
    const shardAfter = async (known: string[]) => {
      expect((await visit(`/${REF7}`)).status).toBe(302);
      return vi.waitFor(async () => {
        const fresh = (await bucket.list({ prefix: 'dlq/' })).objects.filter(({ key }) => !known.includes(key));
        expect(fresh).toHaveLength(1);
        return fresh[0];
      }, { timeout: 10_000 });
    };
    const first = await shardAfter([]);
    expect(first?.key).toMatch(/^dlq\/\d{4}\/\d\d\/\d\d\/\d\d\/\d\d\/[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.ndjson$/);
    const lines = (await (await bucket.get(first?.key ?? ''))?.text())?.trimEnd().split('\n') ?? [];
    expect(EdgeBatchRequestSchema.parse({ events: lines.map((line) => JSON.parse(line) as unknown) }).events[0]).toMatchObject({ ref_code: REF7, org_id: ORG_ID });
    await shardAfter([first?.key ?? '']);
    // The condition every shard is written under: R2 itself refuses to replace an object.
    expect(await bucket.put(first?.key ?? '', 'other', { onlyIf: { etagDoesNotMatch: '*' } })).toBeNull();
    expect((await bucket.head(first?.key ?? ''))?.etag).toBe(first?.etag);
  });
});
