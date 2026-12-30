import { type EventEnvelope, EventEnvelopeSchema, generateRef7, REF_TOTAL_CHARS, verifySignedRef } from '@waggle/contracts';
import * as fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type ArrivalDeps, createArrivalHandler } from './arrival';
import { verificationKey } from './keys';
import type { PendingRefs, Slot } from './slots';
import { keyring, ORG_ID, randomKey } from './testing/fixtures';
import { active, createBrowser, createOrigin, DESKTOP, FULL_MANIFEST, headerRecord, type Origin, ORIGIN, retired, START } from './testing/origin';

const [REF, OTHER, NURTURE] = Array.from({ length: 3 }, () => generateRef7()) as [string, string, string];

function setup(snapshot = { active: [active(REF), active(OTHER), active(NURTURE, true)] } as Parameters<typeof createOrigin>[0], config = {}) {
  return createOrigin(snapshot, config);
}

function visit(origin: Origin, path: string, init: RequestInit = {}, overrides: Partial<ArrivalDeps> = {}): Promise<Response> {
  const headers = new Headers({ 'User-Agent': DESKTOP });
  new Headers(init.headers).forEach((value, name) => headers.set(name, value));
  return createArrivalHandler({ ...origin.deps, ...overrides })(new Request(`${ORIGIN}${path}`, { ...init, headers }));
}

function locationOf(response: Response): URL {
  expect(response.status).toBe(302);
  return new URL(response.headers.get('Location') ?? '');
}

const refOf = (response: Response) => locationOf(response).searchParams.get('ref');
const cookieHeader = (response: Response) => ({ Cookie: response.headers.getSetCookie()[0]?.split(';')[0] ?? '' });
const arrivalOf = (event: EventEnvelope | undefined) => (event?.event_type === 'arrival' ? event.payload : undefined);
const slot = (ref: string, arrivedAt: number, carried_by: Slot['carried_by'] = 'login_state'): Slot => ({
  ref, via: null, arrived_at: new Date(arrivedAt).toISOString(), carried_by,
});
const holding = (only: Slot): PendingRefs => ({ first: only, last_acq: only, nurture_last: null });

describe('a click on a bare ref', () => {
  it('mints a 44-character origin ref that verifies with the origin key only', async () => {
    const origin = setup();
    const ref = refOf(await visit(origin, `/r/${REF.toLowerCase()}`)) ?? '';
    expect(ref).toHaveLength(REF_TOTAL_CHARS);
    const nowUnix = START / 1000;
    const verify = (keys: typeof origin.deps.originKeys) =>
      verifySignedRef(ref, { orgId: ORG_ID, nowUnix, expectedMintSource: 'origin', resolveKey: (_source, kid) => verificationKey(keys, kid, nowUnix) });
    expect(verify(origin.deps.originKeys)).toEqual({
      ok: true, ref7: REF, clickId: expect.stringMatching(/^[0-7][0-9a-f]{11}$/), isNurture: false, mintedAtUnix: nowUnix, kid: 2, mintSource: 'origin',
    });
    expect(verify(keyring(2))).toEqual({ ok: false, code: 'bad_mac' });
  });

  it('records exactly one arrival with carry false for the minted ref', async () => {
    const origin = setup();
    const response = await visit(origin, `/r/${REF}?via=${OTHER}`);
    const ref = refOf(response);
    expect(locationOf(response).href).toBe(`${ORIGIN}/apply?ref=${ref}&via=${OTHER}`);
    expect(origin.events).toEqual([{
      event_id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-7/),
      event_type: 'arrival',
      occurred_at: '2026-10-01T12:00:00.000Z',
      provenance: 'origin_measured',
      payload: {
        ref, click_id: expect.stringMatching(/^[0-7][0-9a-f]{11}$/), click_origin: 'origin_arrival', via: OTHER, carry: false,
        traffic_class: 'human', device_class: 'desktop', ref_integrity: 'origin_signed', registry_status: 'verified', is_nurture: false,
      },
    }]);
    expect(EventEnvelopeSchema.safeParse(origin.events[0]).success).toBe(true);
  });

  it('counts every click on the same link separately, whatever the visitor carries', async () => {
    const origin = setup();
    const first = await visit(origin, `/r/${REF}`);
    await visit(origin, `/r/${REF}`, { headers: cookieHeader(first) });
    expect(origin.events.map((event) => arrivalOf(event)?.carry)).toEqual([false, false]);
    expect(new Set(origin.events.map((event) => arrivalOf(event)?.click_id)).size).toBe(2);
  });

  it('takes the nurture flag from the registry', async () => {
    const origin = setup();
    const response = await visit(origin, `/r/${NURTURE}`);
    expect(arrivalOf(origin.events[0])).toMatchObject({ is_nurture: true });
    expect(origin.opened(cookieHeader(response).Cookie)).toMatchObject({ first: { ref: refOf(response) }, last_acq: null, nurture_last: { ref: refOf(response) } });
  });

  it('adds the click to the refs in the cookie', async () => {
    const origin = setup();
    const first = await visit(origin, `/r/${REF}`);
    origin.advance(60_000);
    const second = await visit(origin, `/r/${OTHER}`, { headers: cookieHeader(first) });
    expect(origin.opened(cookieHeader(second).Cookie)).toMatchObject({
      first: { ref: refOf(first), arrived_at: '2026-10-01T12:00:00.000Z' }, last_acq: { ref: refOf(second), arrived_at: '2026-10-01T12:01:00.000Z' },
    });
  });

  it('labels bots, and link previews that fetch the page like a browser', async () => {
    const origin = setup();
    await visit(origin, `/r/${REF}`, { headers: { 'User-Agent': 'curl/8.5.0' } });
    await visit(origin, `/r/${REF}`, { headers: { 'User-Agent': 'Slackbot-LinkExpanding 1.0' } });
    expect(origin.events.map((event) => arrivalOf(event)?.traffic_class)).toEqual(['bot', 'preview']);
  });

  it('still counts, as a bare ref, when the signing key is not usable', async () => {
    const origin = setup();
    const originKeys = keyring(2, randomKey(), { verify_until: new Date(START).toISOString() });
    const response = await visit(origin, `/r/${REF}`, {}, { originKeys });
    expect(refOf(response)).toBe(REF);
    expect(arrivalOf(origin.events[0])).toMatchObject({ ref: REF, click_id: null, carry: false, ref_integrity: 'registry_bare' });
    expect(origin.warnings).toEqual(['mint_failed']);
  });
});

describe('a signed ref', () => {
  it('is carried only when the slot is older than exactly 5 seconds', async () => {
    const origin = setup();
    const first = await visit(origin, `/r/${REF}`);
    const ref = refOf(first) ?? '';
    const repeat = () => visit(origin, `/r/${ref}`, { headers: cookieHeader(first) });

    origin.advance(5000);
    expect(refOf(await repeat())).toBe(ref);
    expect(origin.events).toHaveLength(1);

    origin.advance(1);
    expect(refOf(await repeat())).toBe(ref); // never minted again
    expect(origin.events).toHaveLength(2);
    expect(arrivalOf(origin.events[1])).toEqual({ ...arrivalOf(origin.events[0]), carry: true });
  });

  it('matches the login state as well as the cookie', async () => {
    const origin = setup();
    const ref = origin.signed(REF, 'edge');
    const arrive = (ageMs: number) => visit(origin, `/r/${ref}`, {}, { loginState: async () => holding(slot(ref, START - ageMs)) });
    await arrive(5000);
    expect(origin.events).toEqual([]);
    await arrive(5001);
    expect(origin.events.map(arrivalOf)).toMatchObject([{ ref, carry: true, ref_integrity: 'signed_click' }]);
  });

  it('from the edge logs nothing without a slot, because the edge has counted it', async () => {
    const origin = setup();
    const ref = origin.signed(REF, 'edge', { ageS: 3600 });
    const response = await visit(origin, `/r/${ref}`);
    expect(refOf(response)).toBe(ref);
    expect(origin.events).toEqual([]);
    expect(origin.opened(cookieHeader(response).Cookie)?.first?.ref).toBe(ref);
  });

  it('is not carried by the slot of another click on the same link', async () => {
    const origin = setup();
    const [mine, other] = [origin.signed(REF, 'edge'), origin.signed(REF, 'edge')];
    await visit(origin, `/r/${mine}`, {}, { loginState: async () => holding(slot(other, START - 60_000)) });
    expect(origin.events).toEqual([]);
  });

  it('from this origin is logged with carry false without a slot and keeps its click id', async () => {
    const origin = setup();
    const ref = origin.signed(REF, 'origin', { ageS: 3600 });
    await visit(origin, `/r/${ref}`);
    await visit(origin, `/r/${ref}`);
    const [first, second] = origin.events.map(arrivalOf);
    expect(first).toMatchObject({ ref, carry: false, ref_integrity: 'origin_signed' });
    expect(second?.click_id).toBe(first?.click_id); // core deduplicates by it
  });
});

describe('refs that must not count', () => {
  const origin = setup({ active: [active(REF)], retired: [retired(OTHER)] });
  const tampered = origin.signed(REF, 'edge', { key: randomKey() });

  it.each([
    ['retired', OTHER, 'retired_ref'],
    ['retired and signed', origin.signed(OTHER, 'edge'), 'retired_ref'],
    ['expired', origin.signed(REF, 'edge', { ageS: 5_184_001 }), 'expired_ref'],
    ['tampered', tampered, 'invalid_ref'],
    ['from the future', origin.signed(REF, 'edge', { ageS: -301 }), 'invalid_ref'],
    ['malformed', 'nonsense', 'invalid_ref'],
    ['badly encoded', '%E0%A4%A', 'invalid_ref'],
    ['missing', '', 'invalid_ref'],
  ])('%s: a clean landing without a ref and without an arrival', async (_name, ref, key) => {
    origin.refErrors.length = 0;
    const response = await visit(origin, `/r/${ref}?via=${REF}&next=${encodeURIComponent('/apply/start?step=2')}`);
    expect(locationOf(response).href).toBe(`${ORIGIN}/apply/start?step=2`);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(origin.events).toEqual([]);
    expect(origin.refErrors).toEqual([key]);
  });

  it('refuses bare refs in strict mode but not signed ones', async () => {
    const strict = setup(undefined, { allowBareFallback: false });
    expect(refOf(await visit(strict, `/r/${REF}`))).toBeNull();
    expect(refOf(await visit(strict, `/r/${strict.signed(REF, 'origin')}`))).not.toBeNull();
    expect([strict.refErrors, strict.events.length]).toEqual([['invalid_ref'], 1]);
  });

  it('reports a missing snapshot as such', async () => {
    const cold = setup();
    cold.publish(null);
    expect(refOf(await visit(cold, `/r/${REF}`))).toBeNull();
    expect(cold.warnings).toEqual(['snapshot_too_old']);
  });

  it('limits unknown bare refs per address and per host, and only those', async () => {
    const limited = setup();
    const handler = createArrivalHandler({ ...limited.deps, clientIp: (request) => request.headers.get('X-Test-Address') });
    const click = async (ref: string, address: string) =>
      refOf(await handler(new Request(`${ORIGIN}/r/${ref}`, { headers: { 'User-Agent': DESKTOP, 'X-Test-Address': address } }))) !== null;
    const clicks = async (count: number, address: (index: number) => string) => {
      const answers: boolean[] = [];
      for (let index = 0; index < count; index++) answers.push(await click(generateRef7(), address(index)));
      return answers.filter(Boolean).length;
    };
    expect(await clicks(12, () => '192.0.2.1')).toBe(10);
    expect(limited.refErrors).toEqual(['rate_limited', 'rate_limited']);
    expect(await clicks(60, (index) => `192.0.2.${index + 10}`)).toBe(50);
    expect(await click(REF, '192.0.2.1')).toBe(true);
    expect(arrivalOf(limited.events[0])).toMatchObject({ registry_status: 'unverified' });
    expect(JSON.stringify(limited.events)).not.toContain('192.0.2');
  });
});

describe('speculative requests', () => {
  it.each<[string, RequestInit]>([
    ['HEAD', { method: 'HEAD' }],
    ['OPTIONS', { method: 'OPTIONS' }],
    ['Sec-Purpose', { headers: { 'Sec-Purpose': 'prefetch;prerender' } }],
    ['Next-Router-Prefetch', { headers: { 'Next-Router-Prefetch': '1' } }],
    ['X-Purpose', { headers: { 'X-Purpose': 'preview' } }],
  ])('%s: nothing logged, minted or set, but the ref stays', async (_name, init) => {
    const origin = setup();
    const response = await visit(origin, `/r/${REF}?via=${OTHER}`, init);
    expect(locationOf(response).search).toBe(`?ref=${REF}&via=${OTHER}`);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(refOf(await visit(origin, '/r/nonsense', init))).toBeNull();
    expect([origin.events, origin.refErrors]).toEqual([[], []]);
  });

  it('counts a request without any Sec-Fetch header', async () => {
    const origin = setup();
    await visit(origin, `/r/${REF}`);
    expect(origin.events).toHaveLength(1);
  });
});

describe('the redirect target', () => {
  const origin = setup();
  const target = async (query: string) => {
    const url = locationOf(await visit(origin, `/r/nonsense?${query}`));
    expect(url.origin).toBe(ORIGIN);
    return url.href.slice(ORIGIN.length);
  };

  it.each([
    ['next=%2Fapply', '/apply'],
    ['next=%2Fapply%2Fteam%3Ftab%3Da%2520b%23top', '/apply/team?tab=a%20b#top'],
    ['next=%2Fevents%2F7', '/events/7'],
    ['next=%2Fevents', '/events'],
  ])('follows %s', async (query, path) => {
    expect(await target(query)).toBe(path);
  });

  it.each([
    'next=%2Fapplyx', 'next=%2Fadmin', 'next=%2FApply', 'next=%2F', 'next=', 'next', 'next=%2Fapply%2Fa&next=%2Fapply%2Fb',
    // off-origin
    'next=https%3A%2F%2Fevil.example', 'next=https://evil.example', 'next=//evil.example', 'next=%2F%2Fevil.example', 'next=/%5Cevil.example',
    'next=%5C%5Cevil.example', 'next=%2F%09%2Fevil.example', 'next=%2F%0A%2Fevil.example', 'next=javascript%3Aalert(1)', 'n%65xt=%2F%2Fevil.example',
    // encoded twice
    'next=%252F%252Fevil.example', 'next=%2F%252Fevil.example', 'next=%2F%255Cevil.example',
    // out of the allowed prefix
    'next=%2Fapply%2F..%2Fadmin', 'next=%2Fapply%2F%252e%252e%2Fadmin', 'next=%2Fapply%2F.%252E%2Fadmin', 'next=%2Fapply%5C..%5Cadmin',
    'next=%2Fapply%2F..%252Fadmin', 'next=%2Fapply%2F..%255Cadmin', 'next=%2Fapply%2F..', 'next=%2Fapply%2F..%3Fa%3D1',
  ])('ignores %s', async (query) => {
    expect(await target(query)).toBe('/apply');
  });

  it('stays on the origin and inside the allowed paths for any next=', async () => {
    const piece = fc.constantFrom('/', '\\', ':', '%2F', '%5C', '%2e', '%25', '%09', '.', '..', '@', '//', 'apply', 'admin', 'evil.example', '?', '#', '&next=');
    await fc.assert(
      fc.asyncProperty(fc.array(piece, { maxLength: 8 }), fc.boolean(), async (pieces, encode) => {
        const next = pieces.join('');
        const url = locationOf(await visit(origin, `/r/${REF}?next=${encode ? encodeURIComponent(`/apply/${next}`) : next}`));
        expect(url.origin).toBe(ORIGIN);
        expect(url.pathname).toMatch(/^\/apply(?:\/|$)/);
        expect(url.searchParams.getAll('ref')).toHaveLength(1);
      }),
      { numRuns: 300 },
    );
  });

  it('replaces refs that next= brought along', async () => {
    const next = encodeURIComponent(`/apply?a=1&ref=${OTHER}&via=${OTHER}&b=%41#top`);
    const url = locationOf(await visit(origin, `/r/${REF}?next=${next}`));
    const ref = url.searchParams.get('ref');
    expect(url.href).toBe(`${ORIGIN}/apply?a=1&b=%41&ref=${ref}#top`);
    expect(ref).toHaveLength(REF_TOTAL_CHARS);
    expect(await target(`next=${next}`)).toBe('/apply?a=1&b=%41#top');
  });

  it.each([OTHER, OTHER.toLowerCase()])('keeps the relay %s in canonical form', async (via) => {
    expect(locationOf(await visit(origin, `/r/${REF}?via=${via}`)).searchParams.get('via')).toBe(OTHER);
  });

  it.each(['nonsense', '', 'person%40example.invalid'])('drops the relay %j, which is not a ref', async (via) => {
    expect(locationOf(await visit(origin, `/r/${REF}?via=${via}`)).searchParams.has('via')).toBe(false);
  });

  it.each(['apply', '//evil.example', 'https://evil.example', '/a/../b', ''])('refuses the default path %j at start', (defaultPath) => {
    expect(() => createArrivalHandler({ ...origin.deps, landing: { defaultPath, allowedPathPrefixes: [] } })).toThrow(RangeError);
  });
});

describe('every response', () => {
  it('forbids caching, referrers, indexing and framing', async () => {
    const origin = setup();
    const off = setup(undefined, { manifest: { ...FULL_MANIFEST, supports_arrival_logging: false } });
    const responses = await Promise.all([
      visit(origin, `/r/${REF}`), visit(origin, '/r/nonsense'), visit(origin, `/r/${REF}`, { method: 'HEAD' }), visit(origin, `/r/${REF}`, { method: 'POST' }),
      visit(off, `/r/${REF}`),
    ]);
    expect(responses.map(({ status }) => status)).toEqual([302, 302, 302, 405, 404]);
    for (const { headers } of responses) {
      expect(headerRecord(headers)).toMatchObject({
        'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex', 'content-security-policy': "frame-ancestors 'none'",
      });
    }
    expect(off.events).toEqual([]);
    expect(origin.events).toHaveLength(1); // the GET, not the POST
  });
});

describe('the cookie', () => {
  const manifest = { ...FULL_MANIFEST, supports_first_party_cookie: false };

  it.each([
    ['M0', { privacyMode: 'M0', cookieMode: 'off' }],
    ['M1', { privacyMode: 'M1', cookieMode: 'off' }],
    ['no consent yet', { cookieMode: 'consent_gated' }],
    ['no capability', { manifest }],
  ])('is not set with %s, while the click still counts', async (_name, config) => {
    const origin = setup(undefined, config);
    const response = await visit(origin, `/r/${REF}`);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(refOf(response)).not.toBeNull();
    expect(origin.events).toHaveLength(1);
  });

  it('respects Global Privacy Control when consent-gated', async () => {
    const origin = setup(undefined, { cookieMode: 'consent_gated' });
    const consented = { hasConsent: () => true };
    expect((await visit(origin, `/r/${REF}`, { headers: { 'Sec-GPC': '1' } }, consented)).headers.getSetCookie()).toEqual([]);
    expect((await visit(origin, `/r/${REF}`, {}, consented)).headers.getSetCookie()).toHaveLength(1);
  });

  it('is not set for a user who opted out', async () => {
    const response = await visit(setup(), `/r/${REF}`, {}, { isOptedOut: () => true });
    expect(response.headers.getSetCookie()).toEqual([]);
  });
});

describe('failures around the click', () => {
  it('sends the visitor on when the outbox fails', async () => {
    const origin = setup();
    const response = await visit(origin, `/r/${REF}`, {}, { outbox: { append: () => Promise.reject(new Error('database is down')) } });
    expect(refOf(response)).toHaveLength(REF_TOTAL_CHARS);
    expect(origin.refErrors).toEqual(['outbox_error']);
  });

  it('sends the visitor on when the login state cannot be read', async () => {
    const origin = setup();
    const response = await visit(origin, `/r/${REF}`, {}, { loginState: () => Promise.reject(new Error('database is down')) });
    expect(refOf(response)).toHaveLength(REF_TOTAL_CHARS);
    expect([origin.warnings, origin.events.length]).toEqual([['login_state_failed'], 1]);
  });

  it('does not read a login state the program may not use', async () => {
    const loginState = vi.fn(async () => null);
    await visit(setup(undefined, { privacyMode: 'M0', cookieMode: 'off' }), `/r/${REF}`, {}, { loginState });
    expect(loginState).not.toHaveBeenCalled();
  });
});

describe('cost of a request', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('makes no outbound call and stays far below 50 ms at p95', async () => {
    const outbound = vi.fn();
    vi.stubGlobal('fetch', outbound);
    const refs = Array.from({ length: 1000 }, () => active(generateRef7()));
    const origin = setup({ active: [...refs, active(REF)] });
    const browser = createBrowser(origin);
    await browser.open(`/r/${REF}`);
    const handler = createArrivalHandler(origin.deps);
    const durations: number[] = [];
    for (let index = 0; index < 300; index++) {
      const request = browser.request(`/r/${REF}?next=%2Fapply%2F${index}`);
      const start = performance.now();
      await handler(request);
      durations.push(performance.now() - start);
    }
    expect(durations.sort((a, b) => a - b)[Math.floor(durations.length * 0.95)]).toBeLessThan(50);
    expect(outbound).not.toHaveBeenCalled();
  });
});
