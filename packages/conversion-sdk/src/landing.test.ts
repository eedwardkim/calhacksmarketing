import { ApiErrorDtoSchema, generateRef7 } from '@waggle/contracts';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { clearCookieHeader, cookieTarget, sealCookie, setCookieHeader } from './cookie';
import { createLandingMiddleware, LANDING_MATCHER, type LandingDecision, type LandingDeps } from './landing';
import type { PendingRefs, Slot } from './slots';
import { keyring, OTHER_PROGRAM_ID, programConfig, randomKey } from './testing/fixtures';
import { active, createBrowser, createOrigin, DESKTOP, headerRecord, type Origin, ORIGIN, retired, START } from './testing/origin';

const [REF, OTHER, THIRD] = Array.from({ length: 3 }, () => generateRef7()) as [string, string, string];
const DAY_MS = 86_400_000;

function setup(snapshot = { active: [active(REF), active(OTHER), active(THIRD)] } as Parameters<typeof createOrigin>[0], config = {}) {
  return createOrigin(snapshot, config);
}

function land(origin: Origin, path: string, init: RequestInit = {}, overrides: Partial<LandingDeps> = {}): Promise<LandingDecision> {
  const headers = new Headers({ 'User-Agent': DESKTOP });
  new Headers(init.headers).forEach((value, name) => headers.set(name, value));
  return createLandingMiddleware({ ...origin.deps, ...overrides })(new Request(`${ORIGIN}${path}`, { ...init, headers }));
}

function summary(decision: LandingDecision) {
  const headers = decision.kind === 'respond' ? decision.response.headers : decision.headers;
  return {
    kind: decision.kind,
    location: headers.get('Location')?.replace(ORIGIN, '') ?? null,
    cookies: headers.getSetCookie().length,
    privacy: [headers.get('Referrer-Policy'), headers.get('Cache-Control')],
  };
}

const PRIVATE = ['no-referrer', 'no-store'];
const UNTOUCHED = { kind: 'continue', location: null, cookies: 0, privacy: [null, null] };

const target = cookieTarget(programConfig(), { nodeEnv: 'production', hostname: 'origin.example' });
const slot = (ref: string, ageMs = 1000, overrides: Partial<Slot> = {}): Slot => ({
  ref, via: null, arrived_at: new Date(START - ageMs).toISOString(), carried_by: 'url', ...overrides,
});

/** A Cookie header that this origin set earlier. */
function cookieWith(origin: Origin, pending: Partial<PendingRefs>, config = origin.deps.config) {
  const value = sealCookie({ first: null, last_acq: null, nurture_last: null, ...pending }, config, origin.deps.cookieKeys!, new Date(START));
  return { Cookie: `theme=dark; ${target.name}=${value}` };
}

const setCookieOf = (decision: LandingDecision) =>
  (decision.kind === 'respond' ? decision.response.headers : decision.headers).getSetCookie()[0] ?? null;

describe('next=', () => {
  it.each([
    ['/x?next=%2Fprograms%2F1', null],
    ['/x?tab=%zz', null],
    ['/x?next=%2F%2Fevil.example&tab=1', '/x?tab=1'],
    ['/x?next=%252F%252Fevil.example', '/x'],
    ['/x?next=https%3A%2F%2Fevil.example', '/x'],
    ['/x?next=%2F%5Cevil.example', '/x'],
    ['/x?next=%2Fa&next=%2Fb', '/x'],
    ['/x?next', '/x'],
    ['/x?a=%2f+%41&n%65xt=%2F%2Fevil.example&b&c=%zz', '/x?a=%2f+%41&b&c=%zz'],
  ])('%s redirects to %s', async (path, location) => {
    for (const method of ['GET', 'HEAD']) {
      const decision = summary(await land(setup(), path, { method }));
      expect(decision).toEqual(location === null ? UNTOUCHED : { kind: 'respond', location, cookies: 0, privacy: PRIVATE });
    }
  });

  it('keeps the ref when it drops an unsafe target', async () => {
    const decision = await land(setup(), `/x?ref=${REF}&next=%2F%2Fevil.example&via=${OTHER}`);
    expect(summary(decision).location).toBe(`/x?ref=${REF}&via=${OTHER}`);
  });

  it.each(['POST', 'PUT', 'DELETE', 'OPTIONS'])('is refused on %s without a redirect', async (method) => {
    const decision = await land(setup(), '/x?next=%2F%2Fevil.example', { method });
    if (decision.kind !== 'respond') throw new Error('expected a response');
    expect(decision.response.status).toBe(400);
    expect(headerRecord(decision.response.headers)).toMatchObject({
      'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store',
    });
    const body = ApiErrorDtoSchema.parse(await decision.response.json());
    expect(body).toEqual({ error: { code: 'invalid_next_param', message: 'Invalid redirect target.', request_id: null } });
    expect(await land(setup(), '/x?next=%2Fapply', { method })).toMatchObject({ kind: 'continue' });
  });

  it('never sends the browser to another host through a doubled slash in the path', async () => {
    expect(summary(await land(setup(), '//evil.example/x?next=bad')).location).toBe('/evil.example/x');
  });

  it('is checked for prefetches too, because the answer may be shown later', async () => {
    expect(summary(await land(setup(), '/x?next=%2F%2Fevil.example', { headers: { Purpose: 'prefetch' } })).location).toBe('/x');
  });
});

describe('a landing with a ref', () => {
  it('sets the cookie and keeps ref and via on the first visit', async () => {
    const origin = setup();
    const ref = origin.signed(REF, 'edge');
    const decision = await land(origin, `/apply?ref=${ref}&via=${OTHER}`);
    expect(summary(decision)).toEqual({ kind: 'continue', location: null, cookies: 1, privacy: PRIVATE });
    const expected = slot(ref, 0, { via: OTHER });
    expect(origin.opened(setCookieOf(decision))).toEqual({ first: expected, last_acq: expected, nurture_last: null });
  });

  it.each(['edge', 'origin', 'bare'] as const)('strips a %s ref once the browser echoes it, and nothing else', async (kind) => {
    const origin = setup();
    const ref = kind === 'bare' ? REF : origin.signed(REF, kind);
    const browser = createBrowser(origin);
    const path = `/apply?a=%2f+%41&ref=${ref}&b&via=${OTHER}&c=%zz&a=2`;
    expect((await browser.open(path)).urls).toHaveLength(1);
    const second = await browser.open(path);
    expect(second.urls).toEqual([`${ORIGIN}${path}`, `${ORIGIN}/apply?a=%2f+%41&b&c=%zz&a=2`]);
    expect(second.response.status).toBe(200);
  });

  it('strips only the ref that is echoed, not a different one', async () => {
    const origin = setup();
    const [echoed, fresh] = [origin.signed(REF, 'edge'), origin.signed(REF, 'edge')];
    const headers = cookieWith(origin, { first: slot(echoed), last_acq: slot(echoed) });
    expect(summary(await land(origin, `/apply?ref=${echoed}`, { headers }))).toEqual({ kind: 'respond', location: '/apply', cookies: 0, privacy: PRIVATE });

    const other = await land(origin, `/apply?ref=${fresh}`, { headers });
    expect(summary(other)).toMatchObject({ kind: 'continue', cookies: 1 });
    expect(origin.opened(setCookieOf(other))).toMatchObject({ first: { ref: echoed }, last_acq: { ref: fresh } });
  });

  it('stores a new relay before it strips', async () => {
    const origin = setup();
    const browser = createBrowser(origin);
    await browser.open(`/apply?ref=${REF}`);
    expect((await browser.open(`/apply?ref=${REF}&via=${OTHER}`)).urls).toHaveLength(1);
    expect(origin.opened(browser.cookie())?.last_acq?.via).toBe(OTHER);
    expect((await browser.open(`/apply?ref=${REF}&via=${OTHER}`)).urls).toHaveLength(2);
  });

  it('does not touch the cookie again while nothing changes', async () => {
    const origin = setup();
    const browser = createBrowser(origin);
    await browser.open(`/apply?ref=${REF}`);
    const cookie = browser.cookie();
    origin.advance(60_000);
    expect((await browser.open('/apply')).response.headers.getSetCookie()).toEqual([]);
    expect(browser.cookie()).toBe(cookie);
  });

  it('never strips on a method that a redirect would change', async () => {
    const origin = setup();
    const headers = cookieWith(origin, { first: slot(REF), last_acq: slot(REF) });
    expect(summary(await land(origin, `/apply?ref=${REF}`, { method: 'POST', headers }))).toMatchObject({ kind: 'continue', cookies: 0, privacy: PRIVATE });
  });

  it('leaves pages without a ref alone', async () => {
    expect(summary(await land(setup(), '/apply?tab=1&reference=2'))).toEqual(UNTOUCHED);
  });
});

describe('the direct flow', () => {
  it('writes one arrival for /r/ and none for the landing or the strip', async () => {
    const origin = setup();
    const browser = createBrowser(origin);
    const { urls } = await browser.open(`/r/${REF}`);
    // The cookie is already back with the redirect, so the visitor ends on a clean URL.
    expect(urls.map((url) => url.replace(/ref=[^&]+/, 'ref=_'))).toEqual([`${ORIGIN}/r/${REF}`, `${ORIGIN}/apply?ref=_`, `${ORIGIN}/apply`]);
    expect(origin.events).toHaveLength(1);
    origin.advance(60_000);
    await browser.open(urls[1]!);
    await browser.open('/apply');
    expect(origin.events).toHaveLength(1);
  });

  it('keeps the ref in the URL of a browser that blocks cookies', async () => {
    const origin = setup();
    const browser = createBrowser(origin, { cookies: false });
    const { urls } = await browser.open(`/r/${REF}?via=${OTHER}`);
    expect(urls).toHaveLength(2);
    expect(new URL(urls[1]!).searchParams.get('via')).toBe(OTHER);
    expect((await browser.open(urls[1]!)).urls).toEqual([urls[1]]); // and on every reload
  });
});

describe('refs that are not accepted', () => {
  const origin = setup({ active: [active(REF)], retired: [retired(OTHER)] });

  it.each([
    ['retired', origin.signed(OTHER, 'edge')],
    ['retired bare', OTHER],
    ['expired', origin.signed(REF, 'edge', { ageS: 5_184_001 })],
    ['tampered', origin.signed(REF, 'edge', { key: randomKey() })],
    ['malformed', 'nonsense'],
    ['empty', ''],
  ])('%s: no redirect, no cookie, and the URL stays, visit after visit', async (_name, ref) => {
    const browser = createBrowser(origin);
    for (let visits = 0; visits < 3; visits++) {
      const { urls, response } = await browser.open(`/apply?ref=${ref}&via=${REF}`);
      expect(urls).toHaveLength(1);
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
    }
  });

  it('a ref that is retired after it was stored: the cookie goes, the URL stays, no loop', async () => {
    const live = setup();
    const browser = createBrowser(live);
    await browser.open(`/apply?ref=${REF}`);
    live.publish({ retired: [retired(REF)] });
    const { urls, response } = await browser.open(`/apply?ref=${REF}`);
    expect(urls).toHaveLength(1);
    expect(response.headers.getSetCookie()).toEqual([clearCookieHeader(target)]);
    expect(browser.cookie()).toBeNull();
    expect((await browser.open(`/apply?ref=${REF}`)).response.headers.getSetCookie()).toEqual([]);
  });

  it('a ref that expired in the cookie: the same', async () => {
    const live = setup();
    const ref = live.signed(REF, 'edge');
    const browser = createBrowser(live);
    await browser.open(`/apply?ref=${ref}`);
    live.advance(60 * DAY_MS + 1000);
    live.publish({ active: [active(REF)] });
    const { urls } = await browser.open(`/apply?ref=${ref}`);
    expect(urls).toHaveLength(1);
    expect(browser.cookie()).toBeNull();
  });

  it('redirects at most once for any mix of refs, relays and cookies', async () => {
    const refs = [REF, OTHER, origin.signed(REF, 'edge'), origin.signed(REF, 'origin'), origin.signed(REF, 'edge', { key: randomKey() }), 'x', ''];
    const step = fc.record({ ref: fc.constantFrom(...refs), via: fc.constantFrom(null, ...refs), advanceS: fc.constantFrom(0, 6) });
    await fc.assert(
      fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 6 }), async (steps) => {
        const browser = createBrowser(origin);
        for (const { ref, via, advanceS } of steps) {
          origin.advance(advanceS * 1000);
          const { urls } = await browser.open(`/apply?ref=${ref}${via === null ? '' : `&via=${via}`}`);
          expect(urls.length).toBeLessThanOrEqual(2);
        }
      }),
      { numRuns: 100 },
    );
  });
});

describe('an incoming cookie', () => {
  const CLEARED = { kind: 'continue', location: null, cookies: 1, privacy: PRIVATE };
  const clearing = clearCookieHeader(target);

  it('is cleared when all of its refs are dead', async () => {
    const origin = setup({ active: [active(REF)], retired: [retired(OTHER, START - 5000)] });
    const dead = slot(OTHER);
    const decision = await land(origin, '/apply', { headers: cookieWith(origin, { first: dead, last_acq: dead }) });
    expect(summary(decision)).toEqual(CLEARED);
    expect(setCookieOf(decision)).toBe(clearing);
  });

  it('is rewritten when only some of them are', async () => {
    const origin = setup({ active: [active(REF)], retired: [retired(OTHER, START - 5000)] });
    const decision = await land(origin, '/apply', { headers: cookieWith(origin, { first: slot(REF, 9000), last_acq: slot(OTHER) }) });
    const survivor = slot(REF, 9000, { carried_by: 'cookie' });
    expect(origin.opened(setCookieOf(decision))).toEqual({ first: survivor, last_acq: survivor, nurture_last: null });
  });

  it('loses a bare ref after 60 days, although each rewrite renews the cookie', async () => {
    const origin = setup();
    const kept = await land(origin, '/apply', { headers: cookieWith(origin, { first: slot(REF, 60 * DAY_MS), last_acq: slot(OTHER) }) });
    expect(summary(kept).cookies).toBe(0);
    const aged = await land(origin, '/apply', { headers: cookieWith(origin, { first: slot(REF, 60 * DAY_MS + 1), last_acq: slot(OTHER) }) });
    expect(origin.opened(setCookieOf(aged))?.first?.ref).toBe(OTHER);
  });

  it('is cleared when it cannot be read or belongs to another program', async () => {
    const origin = setup();
    const foreign = cookieWith(origin, { first: slot(REF) }, programConfig({ programId: OTHER_PROGRAM_ID }));
    for (const headers of [{ Cookie: `${target.name}=garbage` }, { Cookie: `${target.name}=` }, foreign]) {
      expect(setCookieOf(await land(origin, '/apply', { headers }))).toBe(clearing);
    }
  });

  it('is replaced when it cannot be read and a new ref arrives', async () => {
    const origin = setup();
    const decision = await land(origin, `/apply?ref=${REF}`, { headers: { Cookie: `${target.name}=garbage` } });
    expect(summary(decision)).toMatchObject({ kind: 'continue', cookies: 1 });
    expect(origin.opened(setCookieOf(decision))?.first?.ref).toBe(REF);
  });

  it('survives a process that has no registry snapshot yet', async () => {
    const origin = setup();
    const [edge, own] = [origin.signed(REF, 'edge'), origin.signed(OTHER, 'origin')];
    const headers = cookieWith(origin, { first: slot(edge, 9000), last_acq: slot(own) });
    origin.publish(null);
    expect(summary(await land(origin, '/apply', { headers }))).toEqual(UNTOUCHED);
    // Nothing can be verified now, so nothing is stripped either.
    expect(summary(await land(origin, `/apply?ref=${edge}`, { headers }))).toEqual({ ...UNTOUCHED, privacy: PRIVATE });
  });

  it.each([
    ['the program may not use one', { privacyMode: 'M1', cookieMode: 'off' }, {}, {}],
    ['consent is missing', { cookieMode: 'consent_gated' }, {}, {}],
    ['the visitor sends Sec-GPC', { cookieMode: 'consent_gated' }, { hasConsent: () => true }, { 'Sec-GPC': '1' }],
    ['the user opted out', {}, { isOptedOut: () => true }, {}],
    ['the origin has no cookie keys', {}, { cookieKeys: undefined }, {}],
  ])('is cleared and never strips when %s', async (_name, config, overrides, extra) => {
    const origin = setup(undefined, config);
    const headers = { ...cookieWith(origin, { first: slot(REF), last_acq: slot(REF) }), ...extra };
    const withCookie = await land(origin, `/apply?ref=${REF}`, { headers }, overrides);
    expect(summary(withCookie)).toEqual(CLEARED);
    expect(setCookieOf(withCookie)).toBe(clearing);
    const without = await land(origin, `/apply?ref=${REF}`, { headers: extra }, overrides);
    expect(summary(without)).toEqual({ ...CLEARED, cookies: 0 });
  });

  it('is used with consent, and with Sec-GPC when the program does not depend on consent', async () => {
    const gated = setup(undefined, { cookieMode: 'consent_gated' });
    expect(summary(await land(gated, `/apply?ref=${REF}`, {}, { hasConsent: () => true })).cookies).toBe(1);
    expect(summary(await land(setup(), `/apply?ref=${REF}`, { headers: { 'Sec-GPC': '1' } })).cookies).toBe(1);
  });

  it('does not take the site down when the signing key is unusable', async () => {
    const origin = setup();
    const cookieKeys = keyring(5, randomKey(), { verify_until: new Date(START).toISOString() });
    expect(summary(await land(origin, `/apply?ref=${REF}`, {}, { cookieKeys }))).toEqual({ ...CLEARED, cookies: 0 });
    expect(origin.warnings).toEqual(['cookie_seal_failed']);
  });

  it('uses the development name on localhost', async () => {
    const origin = setup();
    const middleware = createLandingMiddleware({ ...origin.deps, nodeEnv: 'development' });
    const decision = await middleware(new Request(`http://localhost:3000/apply?ref=${REF}`, { headers: { 'User-Agent': DESKTOP } }));
    expect(setCookieOf(decision)).toMatch(/^w_dev_[0-9a-f]{8}_[0-9a-f]{8}_ref=[^;]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=5184000$/);
  });
});

describe('a prefetch', () => {
  it.each<[string, RequestInit]>([
    ['HEAD', { method: 'HEAD' }],
    ['Purpose', { headers: { Purpose: 'prefetch' } }],
    ['Next-Router-Prefetch', { headers: { 'Next-Router-Prefetch': '1' } }],
    ['X-Moz', { headers: { 'X-Moz': 'prefetch' } }],
  ])('by %s sets no cookie and strips nothing', async (_name, init) => {
    const origin = setup();
    const untouched = { ...UNTOUCHED, privacy: PRIVATE };
    expect(summary(await land(origin, `/apply?ref=${REF}`, init))).toEqual(untouched);
    const headers = { ...cookieWith(origin, { first: slot(REF) }), ...(init.headers as Record<string, string> | undefined) };
    expect(summary(await land(origin, `/apply?ref=${REF}`, { ...init, headers }))).toEqual(untouched);
  });
});

describe('the result for the app', () => {
  it('can be appended to a response that already sets a cookie', async () => {
    const origin = setup();
    const decision = await land(origin, `/apply?ref=${REF}`);
    if (decision.kind !== 'continue') throw new Error('expected no redirect');
    const response = new Response('page', { headers: { 'Set-Cookie': 'theme=dark' } });
    decision.headers.forEach((value, name) => response.headers.append(name, value));
    expect(response.headers.getSetCookie()).toEqual(['theme=dark', setCookieOf(decision)]);
    expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
  });

  it('sets exactly the documented cookie attributes', async () => {
    const value = setCookieOf(await land(setup(), `/apply?ref=${REF}`)) ?? '';
    expect(value).toBe(setCookieHeader(/=([^;]+)/.exec(value)?.[1] ?? '', target));
    expect(value).toMatch(/^__Host-w_[0-9a-f]{8}_[0-9a-f]{8}_ref=/);
  });
});

describe('LANDING_MATCHER', () => {
  it('skips the wire API, route handlers and framework files', () => {
    const matches = (path: string) => new RegExp(`^${LANDING_MATCHER}$`).test(path);
    for (const path of ['/v1/ingest/events', '/api/health', '/_next/static/a.js', '/favicon.ico']) expect(matches(path), path).toBe(false);
    for (const path of ['/', '/apply', `/r/${REF}`, '/login', '/v1x', '/favicon.icon']) expect(matches(path), path).toBe(true);
  });
});
