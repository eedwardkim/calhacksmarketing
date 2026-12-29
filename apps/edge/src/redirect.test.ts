import { EdgeBatchItemSchema } from '@waggle/contracts/ingest';
import { kvBindingKey } from '@waggle/contracts/kv';
import type { TrafficClassifierPort } from '@waggle/contracts/ports';
import { decodeSignedRef } from '@waggle/contracts/ref-codec';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { fakeRedirectEnv } from '../test/fakes';
import {
  BAD_PAD, BINDING_KEY, bindingValue, edgeKeyrings, GOLDEN_NOW_MS, HOST_ID, HOST_KEY, HOSTNAME, hostValue, LANDING, linkEntries, ORG_ID, OTHER_ORG_ID, PLACEMENT_ID,
  PROGRAM_ID, REF7, retiredValue, scheduleTo, STATE_KEY, stateValue, V1_EDGE, V3_ORIGIN,
} from '../test/fixtures';
import { stubClassifier } from '../test/stub-classifier';
import { createRedirectHandler } from './redirect';

const VISITOR_IP = '192.0.2.44';
const PASSWORD = 'synthetic';
const FALLBACK = 'https://www.example.invalid/ended';
let logged: MockInstance<typeof console.error>;

beforeEach(() => void (logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)));
afterEach(() => void vi.restoreAllMocks());

interface Visit {
  entries?: Map<string, string>;
  classifier?: TrafficClassifierPort;
  init?: RequestInit;
  env?: Partial<ReturnType<typeof fakeRedirectEnv>['env']>;
}

async function visit(path: string, { entries = linkEntries(), classifier = stubClassifier, init, env }: Visit = {}) {
  const fake = fakeRedirectEnv(entries);
  const handler = createRedirectHandler({ classifier, now: () => GOLDEN_NOW_MS });
  const response = await handler(new Request(`https://${HOSTNAME}${path}`, init), { ...fake.env, ...env }, fake.ctx);
  await fake.settled();
  const location = response.headers.get('Location');
  return { ...fake, response, location: location === null ? null : new URL(location) };
}

const log = () => logged.mock.calls.flat().join('\n');

describe('an active link', () => {
  it('goes straight to the landing page with a fresh signed ref, no cookies and nothing cached', async () => {
    const { response, location, events } = await visit(`/${REF7}`);
    expect(response.status).toBe(302);
    expect(`${location?.origin}${location?.pathname}`).toBe(LANDING);
    expect([...(location?.searchParams.keys() ?? [])]).toEqual(['ref']);
    expect(location?.searchParams.get('ref')).toHaveLength(44);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(response.headers.get('Set-Cookie')).toBeNull();

    const decoded = decodeSignedRef(location?.searchParams.get('ref') ?? '');
    expect(decoded).toMatchObject({ ok: true, ref7: REF7, mintSource: 'edge', isNurture: false });
    expect(events).toHaveLength(1);
    expect(EdgeBatchItemSchema.parse(events[0])).toMatchObject({
      org_id: ORG_ID, program_id: PROGRAM_ID, placement_ref_id: PLACEMENT_ID, host_id: HOST_ID, ref_code: REF7, click_id: decoded.ok && decoded.clickId,
      click_origin: 'edge_redirect', carry: false, is_nurture: false, ref_integrity: 'signed_click', registry_status: 'verified', traffic_class: 'human', device_class: 'desktop',
      via_ref: null, occurred_at: new Date(GOLDEN_NOW_MS).toISOString(),
    });
  });

  it('marks a nurture placement in the ref and in the event', async () => {
    const { location, events } = await visit(`/${REF7}`, { entries: linkEntries(bindingValue({ is_nurture: true })) });
    expect(decodeSignedRef(location?.searchParams.get('ref') ?? '')).toMatchObject({ ok: true, isNurture: true });
    expect(events[0]?.is_nurture).toBe(true);
  });

  it('keeps the query of the landing page, replaces its ref and forwards nothing else of the visitor', async () => {
    const entries = linkEntries(bindingValue({ schedule: scheduleTo(`${LANDING}?lang=en&ref=old&via=old`) }));
    const { location } = await visit(`/${REF7}?utm_source=x&ref=${V1_EDGE}`, { entries });
    expect([...(location?.searchParams.keys() ?? [])]).toEqual(['lang', 'ref']);
    expect(location?.searchParams.get('lang')).toBe('en');
    expect(location?.searchParams.get('ref')).not.toBe(V1_EDGE);
  });

  it('forwards a valid via and drops a malformed, blank or oversized one', async () => {
    const good = await visit(`/${REF7}?via=${REF7}`);
    expect(good.location?.searchParams.get('via')).toBe(REF7);
    expect(good.events[0]?.via_ref).toBe(REF7);
    for (const via of ['', '%20', 'someone%40example.invalid', 'a'.repeat(200)]) {
      const { response, location, events } = await visit(`/${REF7}?via=${via}`);
      expect(response.status).toBe(302);
      expect(location?.searchParams.has('via')).toBe(false);
      expect(events[0]?.via_ref).toBeNull();
    }
  });

  it('follows the program state, so one write moves every link of the program', async () => {
    const schedule = { ...scheduleTo(LANDING), closed: { destination_url: 'https://www.example.invalid/closed' } };
    const entries = linkEntries(bindingValue({ schedule }));
    expect((await visit(`/${REF7}`, { entries })).location?.pathname).toBe('/apply');
    entries.set(STATE_KEY, JSON.stringify(stateValue({ v: 2, state: 'closed' })));
    expect((await visit(`/${REF7}`, { entries })).location?.pathname).toBe('/closed');
  });

  it('resolves an alias, on a shared host with its organization prefix', async () => {
    const entries = linkEntries();
    entries.set(kvBindingKey(HOST_ID, 'org-one/spring-fair'), JSON.stringify(bindingValue()));
    const { response, events } = await visit('/Org-One/Spring-Fair', { entries });
    expect(response.status).toBe(302);
    expect(events[0]?.ref_code).toBe(REF7);
  });

  it('mints a new ref when somebody passes on a complete one', async () => {
    const { location, events } = await visit(`/${V1_EDGE}`);
    const ref = location?.searchParams.get('ref') ?? '';
    expect(decodeSignedRef(ref)).toMatchObject({ ok: true, ref7: REF7 });
    expect(ref).not.toBe(V1_EDGE);
    expect(events[0]?.ref_integrity).toBe('signed_click');
  });

  it('still delivers the visitor, with the bare code, when the organization has no signing key', async () => {
    const { location, events } = await visit(`/${REF7}`, { env: { CLICK_REF_EDGE_KEYS_JSON: edgeKeyrings({}, OTHER_ORG_ID) } });
    expect(location?.searchParams.get('ref')).toBe(REF7);
    expect(EdgeBatchItemSchema.parse(events[0])).toMatchObject({ click_id: null, ref_integrity: 'registry_bare', org_id: ORG_ID });
    expect(log()).toContain('no valid signing key');
  });
});

describe('which requests count', () => {
  it.each([
    ['Next-Router-Prefetch', '1'], ['Purpose', 'prefetch'], ['Sec-Purpose', 'prefetch;prerender'], ['X-Purpose', 'preview'], ['X-Moz', 'prefetch'],
  ])('answers but does not log a prefetch (%s: %s)', async (name, value) => {
    const { response, events } = await visit(`/${REF7}`, { init: { headers: { [name]: value } } });
    expect(response.status).toBe(302);
    expect(events).toEqual([]);
  });

  it('logs a visitor without any Sec-Fetch header', async () => {
    const { events } = await visit(`/${REF7}`, { init: { headers: { 'User-Agent': 'synthetic' } } });
    expect(events).toHaveLength(1);
  });

  it('does not log HEAD, even if the classifier has no opinion about it', async () => {
    const classifier = { ...stubClassifier, classify: () => ({ isPrefetch: false, trafficClass: 'human', deviceClass: 'desktop' }) as const };
    const { response, events } = await visit(`/${REF7}`, { init: { method: 'HEAD' }, classifier });
    expect(response.status).toBe(302);
    expect(events).toEqual([]);
  });

  it.each([['OPTIONS', 204], ['POST', 405], ['DELETE', 405]])('answers %s with %i and reads nothing', async (method, status) => {
    const { response, events, reads } = await visit(`/${REF7}`, { init: { method } });
    expect(response.status).toBe(status);
    expect(response.headers.get('Allow')).toBe('GET, HEAD, OPTIONS');
    expect([events, reads]).toEqual([[], []]);
  });

  it('counts the click as unclassified when the classifier fails', async () => {
    const classifier: TrafficClassifierPort = { classify: () => { throw new Error('secret detail'); }, hashDailyIp: () => { throw new Error('secret detail'); } };
    const { response, events } = await visit(`/${REF7}`, { classifier });
    expect(response.status).toBe(302);
    expect(events[0]).toMatchObject({ traffic_class: 'unknown', device_class: 'unknown' });
    expect(log()).not.toContain('secret detail');
    expect((await visit('/no-such-link', { classifier })).events).toHaveLength(1);
  });

  it('shows the classifier neither an address nor a credential, and stores or logs no address', async () => {
    const classify = vi.fn(stubClassifier.classify);
    const headers = {
      'CF-Connecting-IP': VISITOR_IP, 'True-Client-IP': VISITOR_IP, 'X-Real-IP': VISITOR_IP, 'X-Forwarded-For': VISITOR_IP, Forwarded: `for=${VISITOR_IP}`,
      Authorization: 'Bearer synthetic', Cookie: 'a=b', 'User-Agent': 'synthetic', 'Sec-Fetch-Mode': 'navigate',
    };
    for (const path of [`/${REF7}`, '/no-such-link']) {
      const { events, response } = await visit(path, { init: { headers }, classifier: { ...stubClassifier, classify } });
      expect(events).toHaveLength(1);
      expect(JSON.stringify([events, [...response.headers]])).not.toContain(VISITOR_IP);
    }
    expect(classify.mock.calls[0]?.[0]).toEqual({ method: 'GET', userAgent: 'synthetic', headers: { 'sec-fetch-mode': 'navigate', 'user-agent': 'synthetic' } });
    expect(log()).not.toContain(VISITOR_IP);
  });
});

const UNKNOWN_EVENT = {
  org_id: null, program_id: null, placement_ref_id: null, click_id: null, ref_integrity: null, is_nurture: false, registry_status: 'unverified', host_id: HOST_ID, carry: false,
};

describe('a link that cannot be resolved', () => {
  const without = (key: string) => {
    const entries = linkEntries();
    entries.delete(key);
    return entries;
  };

  it.each([
    ['an unknown code', '/no-such-link', linkEntries(), 'no-such-link'],
    ['a valid ref7 without a binding', `/${REF7}`, without(BINDING_KEY), REF7],
    ['a program without a state', `/${REF7}`, without(STATE_KEY), REF7],
    ['a mistyped ref7', '/7K3QXM0', linkEntries(), '7K3QXM0'],
    ['a signed ref with stray padding bits', `/${BAD_PAD}`, linkEntries(), BAD_PAD],
    ['a signed ref of the origin', `/${V3_ORIGIN}`, linkEntries(), REF7],
  ])('%s: 404, nothing minted, and an event without a tenant', async (_name, path, entries, refCode) => {
    const { response, location, events } = await visit(path, { entries });
    expect(response.status).toBe(404);
    expect(await response.text()).toContain('This link is not available');
    expect(location).toBeNull();
    expect(events).toHaveLength(1);
    expect(EdgeBatchItemSchema.parse(events[0])).toMatchObject({ ...UNKNOWN_EVENT, ref_code: refCode });
  });

  it.each([
    ['the host is unknown', without(HOST_KEY)],
    ['the host is not active yet', linkEntries(undefined, undefined, hostValue({ status: 'pending' }))],
    ['the host entry is not JSON', linkEntries().set(HOST_KEY, '{')],
  ])('emits no event at all when %s', async (_name, entries) => {
    const { response, events } = await visit(`/${REF7}`, { entries });
    expect(response.status).toBe(404);
    expect(events).toEqual([]);
  });

  it.each(['[::1]', 'a..example.invalid'])('answers 404, not an error, on the host %s', async (hostname) => {
    const { env, ctx, events, reads } = fakeRedirectEnv(linkEntries());
    const response = await createRedirectHandler({ classifier: stubClassifier })(new Request(`https://${hostname}/${REF7}`), env, ctx);
    expect(response.status).toBe(404);
    expect([reads, events]).toEqual([[], []]);
  });

  it.each(['/', '/admin', '/api/x', '/a/b/c', '/someone@example.invalid'])('answers %s without reading KV', async (path) => {
    const { response, reads, events } = await visit(path);
    expect(response.status).toBe(404);
    expect([reads, events]).toEqual([[], []]);
  });

  it.each([
    ['is not JSON', '{'],
    ['breaks the contract', JSON.stringify({ ...bindingValue(), extra: 1 })],
    ['names another ref than its key', JSON.stringify(bindingValue({ ref_code: '0000000' }))],
  ])('ignores a binding that %s', async (_name, value) => {
    const { response, events } = await visit(`/${REF7}`, { entries: linkEntries().set(BINDING_KEY, value) });
    expect(response.status).toBe(404);
    expect(events[0]).toMatchObject(UNKNOWN_EVENT);
    expect(log()).toContain('ignored');
  });

  it('never serves a binding of another organization on a dedicated host', async () => {
    const own = await visit(`/${REF7}`, { entries: linkEntries(undefined, undefined, hostValue({ org_id: ORG_ID })) });
    expect(own.response.status).toBe(302);
    const other = await visit(`/${REF7}`, { entries: linkEntries(undefined, undefined, hostValue({ org_id: OTHER_ORG_ID })) });
    expect(other.response.status).toBe(404);
    expect(other.events[0]).toMatchObject(UNKNOWN_EVENT);
  });

  it('answers 503 instead of a wrong 404 when KV is down', async () => {
    const LINKS = { get: async () => { throw new Error('secret detail'); } } as unknown as KVNamespace;
    const { response } = await visit(`/${REF7}`, { env: { LINKS } });
    expect(response.status).toBe(503);
    expect(response.headers.get('Retry-After')).toBe('5');
    expect(log()).not.toContain('secret detail');
  });
});

describe('a retired link', () => {
  it.each([
    ['its own fallback first', FALLBACK, 'https://www.example.invalid/program', FALLBACK],
    ['the program fallback second', null, FALLBACK, FALLBACK],
  ])('uses %s, without a ref and without an event', async (_name, own, program, expected) => {
    for (const path of [`/${REF7}`, `/${V1_EDGE}`]) {
      const { response, location, events } = await visit(path, { entries: linkEntries(retiredValue({ fallback_url: own }), stateValue({ fallback_url: program })) });
      expect(response.status).toBe(302);
      expect(location?.href).toBe(expected);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(events).toEqual([]);
    }
  });

  it('is a plain 404 without any fallback, even for a validly signed ref', async () => {
    for (const path of [`/${REF7}`, `/${V1_EDGE}`]) {
      const { response, location } = await visit(path, { entries: linkEntries(retiredValue()) });
      expect(response.status).toBe(404);
      expect(location).toBeNull();
    }
  });

  it('is a plain 404 when the program state is missing as well', async () => {
    const entries = linkEntries(retiredValue());
    entries.delete(STATE_KEY);
    expect((await visit(`/${REF7}`, { entries })).response.status).toBe(404);
  });
});

// Entries of an older or compromised publisher. The current one refuses every one of these.
describe('an unsafe destination', () => {
  const UNSAFE = [
    `${LANDING}?next=https://other.example.invalid`, `${LANDING}?NEXT=1`, `${LANDING}?%6eext=/x`, `${LANDING}?next`, `${LANDING}?a=1&next=`,
    `https://user:${PASSWORD}@www.example.invalid/`, 'https://www.example.invalid:8443/', `${LANDING}#part`, 'https://localhost/', 'https://db.internal/', 'https://127.0.0.1/',
    'https://169.254.169.254/latest', 'https://168.63.129.16/', 'https://[::1]/', 'https://[::ffff:10.0.0.1]/', 'https://www.example.invalid/a/%2e%2e/b', 'https://www.example.invalid/a%2Fb',
  ];

  /** Written past the schema on purpose where it already refuses the URL. */
  const legacy = (value: object, url: string, field: 'schedule' | 'fallback_url') =>
    JSON.stringify({ ...value, ...(field === 'schedule' ? { schedule: scheduleTo(url) } : { fallback_url: url }) });

  it.each(UNSAFE)('is refused before the 302: %s', async (url) => {
    const active = await visit(`/${REF7}`, { entries: linkEntries().set(BINDING_KEY, legacy(bindingValue(), url, 'schedule')) });
    const fallback = await visit(`/${REF7}`, { entries: linkEntries().set(BINDING_KEY, legacy(retiredValue(), url, 'fallback_url')) });
    const program = await visit(`/${REF7}`, { entries: linkEntries(retiredValue()).set(STATE_KEY, legacy(stateValue(), url, 'fallback_url')) });
    for (const { response, location, events } of [active, fallback, program]) {
      expect(response.status).toBe(404);
      expect(location).toBeNull();
      expect(events.filter((event) => event.org_id !== null)).toEqual([]);
    }
  });

  it('is refused even in a season that is not on', async () => {
    const schedule = { ...scheduleTo(LANDING), post_event: { destination_url: `${LANDING}?next` } };
    const { response } = await visit(`/${REF7}`, { entries: linkEntries(bindingValue({ schedule })) });
    expect(response.status).toBe(404);
    expect(log()).toContain('nested_next');
  });
});

describe('when the queue refuses a click', () => {
  const CLICKS = { send: async () => { throw new Error('queue down'); } } as unknown as Queue<never>;

  it('writes it to R2 as a shard and still redirects', async () => {
    const { response, shards } = await visit(`/${REF7}`, { env: { CLICKS } });
    expect(response.status).toBe(302);
    const [[key, body] = ['', '']] = shards;
    expect(shards.size).toBe(1);
    expect(key).toMatch(/^dlq\/\d{4}\/\d\d\/\d\d\/\d\d\/\d\d\/[0-9a-f-]{36}\.ndjson$/);
    expect(EdgeBatchItemSchema.parse(JSON.parse(body))).toMatchObject({ ref_code: REF7, org_id: ORG_ID });
    expect(log()).toContain('ALERT');
  });

  it('says so when R2 fails as well', async () => {
    const DLQ_SHARDS = { put: async () => { throw new Error('r2 down'); } } as unknown as R2Bucket;
    const { response } = await visit(`/${REF7}`, { env: { CLICKS, DLQ_SHARDS } });
    expect(response.status).toBe(302);
    expect(log()).toContain('ALERT a click was lost');
  });
});

describe('somebody guessing codes', () => {
  async function guess(count: number, ip: (index: number) => string) {
    const fake = fakeRedirectEnv(linkEntries());
    let nowMs = GOLDEN_NOW_MS;
    const handler = createRedirectHandler({ classifier: stubClassifier, now: () => nowMs });
    const visitOnce = async (index: number) => {
      const response = await handler(new Request(`https://${HOSTNAME}/guess-${index}`, { headers: { 'CF-Connecting-IP': ip(index) } }), fake.env, fake.ctx);
      expect(response.status).toBe(404);
    };
    for (let index = 0; index < count; index++) await visitOnce(index);
    await fake.settled();
    const inFirstMinute = fake.events.length;
    nowMs += 60_000;
    await visitOnce(count);
    await fake.settled();
    return { inFirstMinute, afterwards: fake.events.length - inFirstMinute };
  }

  it('fills the queue with 10 events per visitor and minute at most', async () => {
    expect(await guess(15, () => VISITOR_IP)).toEqual({ inFirstMinute: 10, afterwards: 1 });
  });

  it('and with 60 per host from many addresses', async () => {
    expect(await guess(75, (index) => `192.0.2.${index}`)).toEqual({ inFirstMinute: 60, afterwards: 1 });
  });
});
