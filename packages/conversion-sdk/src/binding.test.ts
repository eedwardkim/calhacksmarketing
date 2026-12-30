import { type EventEnvelope, EventEnvelopeSchema, generateRef7, InlineRefSchema } from '@waggle/contracts';
import { describe, expect, it } from 'vitest';
import { type BindingDeps, type BindingInput, bindPendingRefs, clearOnSignOut, inlineRefOf, needsBinding } from './binding';
import { clearCookieHeader, cookieTarget } from './cookie';
import { capturePendingRefs, parseLoginState } from './login-state';
import type { PendingRefs, Slot } from './slots';
import { deriveExternalSubjectId } from './subject';
import { keyEntry, keyring, randomKey } from './testing/fixtures';
import { active, createBrowser, createOrigin, FULL_MANIFEST, type Origin, ORIGIN, retired, START } from './testing/origin';

const [REF, OTHER, NURTURE] = Array.from({ length: 3 }, () => generateRef7()) as [string, string, string];
const EMPTY: PendingRefs = { first: null, last_acq: null, nurture_last: null };
const REGISTRY = { active: [active(REF), active(OTHER), active(NURTURE, true)] };

const setup = (config = {}) => createOrigin(REGISTRY, config);
type Tx = EventEnvelope[];
const outbox: BindingDeps<Tx>['outbox'] = { append: async (tx, event) => void tx.push(event) };

function bind(origin: Origin, input: Partial<BindingInput> & { path?: string; cookie?: string | null }, overrides: Partial<BindingDeps<Tx>> = {}, tx: Tx = []) {
  const { path = '/apply', cookie = null, ...rest } = input;
  const request = new Request(`${ORIGIN}${path}`, { headers: cookie === null ? {} : { Cookie: cookie } });
  return bindPendingRefs(tx, { originUserId: 'user-42', request, optedOut: false, occurredAt: origin.deps.now(), ...rest }, { ...origin.deps, outbox, ...overrides });
}

const touchOf = (event: EventEnvelope | undefined) => (event?.event_type === 'touch.bound' ? event.payload : undefined);
const slot = (ref: string, ageMs: number, carried_by: Slot['carried_by'] = 'login_state', via: string | null = null): Slot => ({
  ref, via, arrived_at: new Date(START - ageMs).toISOString(), carried_by,
});
const clearing = (origin: Origin) => clearCookieHeader(cookieTarget(origin.deps.config, { nodeEnv: 'production', hostname: 'origin.example' }));

describe('bindPendingRefs', () => {
  it('writes the touch of the URL ref and asks to clear and strip', async () => {
    const origin = setup();
    const ref = origin.signed(REF, 'edge', { ageS: 60 });
    const tx: Tx = [];
    const result = await bind(origin, { path: `/apply?a=%2f&ref=${ref}&via=${OTHER}&b`, referrerOriginUserId: 'user-7' }, {}, tx);
    const subject = (id: string) => deriveExternalSubjectId(origin.deps.subjectKeys, 'origin.example', id).externalSubjectId;
    expect(tx).toEqual([{
      event_id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-7/),
      event_type: 'touch.bound',
      occurred_at: '2026-10-01T12:00:00.000Z',
      provenance: 'origin_measured',
      payload: {
        identity_namespace: 'origin.example', external_subject_id: subject('user-42'), hmac_key_version: 1, referrer_subject_id: subject('user-7'),
        ref, click_id: expect.stringMatching(/^[0-7][0-9a-f]{11}$/), via: OTHER, arrived_at: '2026-10-01T12:00:00.000Z', carried_by: 'url',
        ref_integrity: 'signed_click', registry_status: 'verified', touch_class: 'click', is_nurture: false,
      },
    }]);
    expect(EventEnvelopeSchema.safeParse(tx[0]).success).toBe(true);
    expect(result).toMatchObject({ events: tx, setCookies: [clearing(origin)], redirectTo: `${ORIGIN}/apply?a=%2f&b` });
    expect(JSON.stringify(result)).not.toMatch(/user-42|user-7/);
  });

  it('merges URL, login state and cookie into one touch per ref and relay', async () => {
    const origin = setup();
    const browser = createBrowser(origin);
    await browser.open(`/apply?ref=${REF}`);
    origin.advance(60_000);
    const loginState = { first: slot(REF, -10_000), last_acq: slot(OTHER, -20_000), nurture_last: slot(NURTURE, -30_000) };
    const { events, pending } = await bind(origin, { path: `/apply?ref=${OTHER}&via=${REF}`, cookie: browser.cookie(), loginState });
    expect(events.map(touchOf).map((touch) => [touch?.ref, touch?.via, touch?.carried_by, touch?.arrived_at, touch?.is_nurture])).toEqual([
      [REF, null, 'cookie', '2026-10-01T12:00:00.000Z', false],
      [OTHER, REF, 'url', '2026-10-01T12:01:00.000Z', false],
      [NURTURE, null, 'login_state', '2026-10-01T12:00:30.000Z', true],
    ]);
    expect(pending.first?.ref).toBe(REF);
  });

  it('writes nothing for refs that are not accepted, clears the cookie and leaves the URL', async () => {
    const origin = setup();
    const browser = createBrowser(origin);
    await browser.open(`/apply?ref=${REF}`);
    origin.publish({ retired: [retired(REF)] });
    const forged = origin.signed(OTHER, 'edge', { key: randomKey() });
    const result = await bind(origin, { path: `/apply?ref=${forged}`, cookie: browser.cookie() });
    expect(result).toEqual({ events: [], pending: EMPTY, setCookies: [clearing(origin)], redirectTo: null });
  });

  it('clears the cookie even when only the middleware of this very request has set one', async () => {
    const origin = setup();
    const browser = createBrowser(origin);
    const request = browser.request(`/apply?ref=${REF}`);
    browser.receive((await origin.handle(request)).headers.getSetCookie());
    expect(browser.cookie()).not.toBeNull();
    const result = await bindPendingRefs([], { originUserId: 'user-42', request, optedOut: false, occurredAt: origin.deps.now() }, { ...origin.deps, outbox });
    browser.receive(result.setCookies);
    expect(browser.cookie()).toBeNull();
  });

  it('never binds an opted-out user and takes the cookie away', async () => {
    const origin = setup();
    const loginState = { ...EMPTY, first: slot(REF, 1000), last_acq: slot(REF, 1000) };
    const result = await bind(origin, { path: `/apply?ref=${REF}&utm_source=news`, loginState, optedOut: true });
    expect(result).toEqual({ events: [], pending: EMPTY, setCookies: [clearing(origin)], redirectTo: null });
  });

  it('counts only the current URL in M0 and sets no cookie header', async () => {
    const origin = setup({ privacyMode: 'M0', cookieMode: 'off' });
    const loginState = { ...EMPTY, first: slot(OTHER, 1000), last_acq: slot(OTHER, 1000) };
    const { events, setCookies } = await bind(origin, { path: `/apply?ref=${REF}`, loginState });
    expect(events.map((event) => touchOf(event)?.ref)).toEqual([REF]);
    expect(setCookies).toEqual([]);
  });

  it('refuses an email address as the user id before anything is written', async () => {
    const tx: Tx = [];
    await expect(bind(setup(), { path: `/apply?ref=${REF}`, originUserId: 'person@example.invalid' }, {}, tx)).rejects.toThrow(RangeError);
    expect(tx).toEqual([]);
  });
});

describe('atomicity', () => {
  /** A transaction that keeps nothing unless its body completes. */
  async function transaction<T>(committed: EventEnvelope[], body: (tx: Tx) => Promise<T>): Promise<T> {
    const tx: Tx = [];
    const result = await body(tx);
    committed.push(...tx);
    return result;
  }

  it('leaves neither events nor cookie changes behind when a write fails', async () => {
    const origin = setup();
    const browser = createBrowser(origin);
    await browser.open(`/apply?ref=${REF}`);
    origin.advance(60_000);
    const before = browser.cookie();
    const committed: EventEnvelope[] = [];
    const login = (failing: boolean) =>
      transaction(committed, (tx) =>
        bind(origin, { path: `/apply?ref=${OTHER}`, cookie: browser.cookie() }, {
          outbox: { append: async (target, event) => {
            if (failing && target.length === 1) throw new Error('disk full');
            target.push(event);
          } },
        }, tx),
      ).then((result) => browser.receive(result.setCookies));

    await expect(login(true)).rejects.toThrow('disk full');
    expect([committed, browser.cookie()]).toEqual([[], before]);
    await login(false); // the refs are still there for the next attempt
    expect(committed.map((event) => touchOf(event)?.ref)).toEqual([REF, OTHER]);
    expect(browser.cookie()).toBeNull();
  });

  it('hands every event to the transaction of the caller', async () => {
    const seen: unknown[] = [];
    const tx: Tx = [];
    await bind(setup(), { path: `/apply?ref=${REF}` }, { outbox: { append: async (target) => void seen.push(target) } }, tx);
    expect(seen).toEqual([tx]);
    expect(seen[0]).toBe(tx);
  });
});

describe('login state across browsers and sites', () => {
  /** What the origin stores in its login attempt and reads back. */
  const stored = (state: PendingRefs) => parseLoginState(JSON.parse(JSON.stringify(state)));

  it('binds a magic link that opens in another browser', async () => {
    const origin = setup();
    const laptop = createBrowser(origin);
    const { urls } = await laptop.open(`/r/${REF}`);
    const loginState = stored(capturePendingRefs({ request: laptop.request('/login') }, origin.deps));
    origin.advance(600_000);
    const phone = createBrowser(origin);
    const { events } = await bind(origin, { path: '/auth/magic?token=t', cookie: phone.cookie(), loginState });
    expect(events.map(touchOf)).toMatchObject([
      { ref: new URL(urls[1]!).searchParams.get('ref'), carried_by: 'login_state', arrived_at: '2026-10-01T12:00:00.000Z', ref_integrity: 'origin_signed' },
    ]);
  });

  it('binds a cross-site form_post, which arrives without the SameSite=Lax cookie', async () => {
    const origin = setup();
    const browser = createBrowser(origin);
    const ref = origin.signed(REF, 'edge');
    await browser.open(`/apply?ref=${ref}`);
    const loginState = stored(capturePendingRefs({ request: browser.request('/login') }, origin.deps));
    const request = new Request(`${ORIGIN}/auth/callback`, { method: 'POST', body: 'code=c' });
    const result = await bindPendingRefs([], { originUserId: 'user-42', request, loginState, optedOut: false, occurredAt: origin.deps.now() }, { ...origin.deps, outbox });
    expect(result.events.map(touchOf)).toMatchObject([{ ref, carried_by: 'login_state' }]);
    browser.receive(result.setCookies);
    expect(browser.cookie()).toBeNull(); // the browser had one, although the request could not show it
  });

  it('binds without any cookie when the ref only travels in next=', async () => {
    const origin = setup({ privacyMode: 'M1', cookieMode: 'off' });
    const browser = createBrowser(origin, { cookies: false });
    const { urls } = await browser.open(`/r/${REF}`);
    const landing = new URL(urls.at(-1)!);
    const login = browser.request(`/login?next=${encodeURIComponent(landing.pathname + landing.search)}`);
    const { events } = await bind(origin, { loginState: stored(capturePendingRefs({ request: login }, origin.deps)) });
    expect(events.map(touchOf)).toMatchObject([{ ref: landing.searchParams.get('ref'), carried_by: 'login_state' }]);
  });

  it('checks the refs again: one that was retired in the meantime no longer binds', async () => {
    const origin = setup();
    const loginState = { ...EMPTY, first: slot(REF, 1000), last_acq: slot(OTHER, 500) };
    origin.publish({ ...REGISTRY, retired: [retired(REF, START - 2000)] });
    expect((await bind(origin, { loginState })).events.map((event) => touchOf(event)?.ref)).toEqual([OTHER]);
  });
});

describe('without a usable registry snapshot', () => {
  it('writes nothing yet and keeps what the visitor carries', async () => {
    const origin = setup();
    const browser = createBrowser(origin);
    const [edge, own] = [origin.signed(REF, 'edge'), origin.signed(OTHER, 'origin')];
    await browser.open(`/apply?ref=${edge}`);
    origin.publish(null);
    const loginState = { ...EMPTY, first: slot(own, 1000), last_acq: slot(own, 1000) };
    const result = await bind(origin, { path: `/apply?ref=${edge}`, cookie: browser.cookie(), loginState });
    expect(result).toMatchObject({ events: [], redirectTo: null });
    expect(origin.warnings).toContain('snapshot_too_old');
    browser.receive(result.setCookies);

    origin.publish(REGISTRY);
    const { events } = await bind(origin, { cookie: browser.cookie() });
    expect(events.map((event) => touchOf(event)?.ref)).toEqual([own, edge]);
  });

  it('does not bind the decided refs a second time', async () => {
    const origin = createOrigin({ active: [active(REF)] });
    const browser = createBrowser(origin);
    const unknown = origin.signed(OTHER, 'edge');
    await browser.open(`/apply?ref=${REF}`);
    origin.advance(1000);
    await browser.open(`/apply?ref=${unknown}`);
    origin.advance(86_401_000); // the snapshot is now too old for refs it does not know
    const first = await bind(origin, { cookie: browser.cookie() });
    expect(first.events.map((event) => touchOf(event)?.ref)).toEqual([REF]);
    browser.receive(first.setCookies);
    origin.publish(REGISTRY);
    expect((await bind(origin, { cookie: browser.cookie() })).events.map((event) => touchOf(event)?.ref)).toEqual([unknown]);
  });

  it('does not fail the login when the cookie cannot be sealed', async () => {
    const origin = setup();
    const ref = origin.signed(REF, 'edge');
    origin.publish(null);
    const cookieKeys = keyring(5, randomKey(), { verify_until: new Date(START).toISOString() });
    const result = await bind(origin, { path: `/apply?ref=${ref}` }, { cookieKeys });
    expect(result.setCookies).toEqual([clearing(origin)]);
    expect(origin.warnings).toEqual(['snapshot_too_old', 'cookie_seal_failed']);
  });
});

describe('UTM parameters without a ref', () => {
  it('become one utm_only touch with normalized values', async () => {
    const { events, redirectTo } = await bind(setup(), { path: '/apply?utm_source=+News%20&utm_medium=E-Mail&utm_content=Top%20Banner&utm_term=' });
    expect(events.map(touchOf)).toMatchObject([{
      ref: null, click_id: null, via: null, carried_by: 'url', ref_integrity: 'utm_only', registry_status: 'unverified', is_nurture: false,
      utm: { source: 'news', medium: 'e-mail', content: 'Top Banner' },
    }]);
    expect(redirectTo).toBeNull();
  });

  it('drops invalid values silently and keeps the valid ones', async () => {
    const path = `/apply?utm_source=news&utm_term=person%40example.invalid&utm_content=${'x'.repeat(129)}&utm_medium=a%00b`;
    expect((await bind(setup(), { path })).events.map((event) => touchOf(event)?.utm)).toEqual([{ source: 'news' }]);
    expect((await bind(setup(), { path: '/apply?utm_source=person%40example.invalid&utm_medium=' })).events).toEqual([]);
  });

  it('do not add a touch next to a ref, not even a refused one', async () => {
    expect((await bind(setup(), { path: `/apply?ref=${REF}&utm_source=news` })).events).toHaveLength(1);
    expect((await bind(setup(), { path: '/apply?ref=nonsense&utm_source=news' })).events).toEqual([]);
  });

  it('count next to an earlier ref from the cookie', async () => {
    const origin = setup();
    const browser = createBrowser(origin);
    await browser.open(`/apply?ref=${REF}`);
    const { events } = await bind(origin, { path: '/apply?utm_source=news', cookie: browser.cookie() });
    expect(events.map((event) => touchOf(event)?.ref_integrity)).toEqual(['registry_bare', 'utm_only']);
  });
});

describe('programs without supports_multi_touch', () => {
  it('write no event, leave the refs in place and offer one for the conversion', async () => {
    const origin = setup({ manifest: { ...FULL_MANIFEST, supports_multi_touch: false } });
    const loginState = { first: slot(REF, 9000), last_acq: slot(OTHER, 5000, 'login_state', REF), nurture_last: slot(NURTURE, 1000) };
    const result = await bind(origin, { path: '/apply?utm_source=news', loginState });
    expect(result).toEqual({ events: [], pending: loginState, setCookies: [], redirectTo: null });
    const inline = inlineRefOf(result.pending);
    expect(inline).toEqual({ ref: OTHER, via: REF, arrived_at: slot(OTHER, 5000).arrived_at });
    expect(InlineRefSchema.safeParse(inline).success).toBe(true);
  });

  it('fall back to nurture, then to nothing', () => {
    const nurture = slot(NURTURE, 1000);
    expect(inlineRefOf({ first: nurture, last_acq: null, nurture_last: nurture })?.ref).toBe(NURTURE);
    expect(inlineRefOf(EMPTY)).toBeNull();
  });
});

describe('needsBinding', () => {
  it('sees a signed-in visitor whose URL the middleware has already cleaned', async () => {
    const origin = setup();
    const browser = createBrowser(origin);
    expect(needsBinding(browser.request('/apply?utm_source=news'), origin.deps)).toBe(false);
    expect(needsBinding(browser.request(`/apply?ref=${REF}`), origin.deps)).toBe(true);
    const { urls } = await browser.open(`/r/${REF}`);
    const page = browser.request(urls.at(-1)!);
    expect(new URL(page.url).search).toBe('');
    expect(needsBinding(page, origin.deps)).toBe(true);
    const { events, setCookies } = await bind(origin, { cookie: browser.cookie() });
    expect(events.map(touchOf)).toMatchObject([{ carried_by: 'cookie', ref_integrity: 'origin_signed' }]);
    browser.receive(setCookies);
    expect(needsBinding(browser.request('/apply'), origin.deps)).toBe(false);
  });
});

describe('clearOnSignOut', () => {
  it('returns the header that deletes the cookie, whether or not the request shows one', () => {
    const origin = setup();
    expect(clearOnSignOut(new Request(`${ORIGIN}/logout`), origin.deps)).toBe(clearing(origin));
  });
});

describe('key rotation', () => {
  it('names the version of the key that derived the subject', async () => {
    const origin = setup();
    const subjectKeys = { active_version: 'v3', keys: { v2: keyEntry(), v3: keyEntry() } };
    const { events } = await bind(origin, { path: `/apply?ref=${REF}` }, { subjectKeys });
    expect(touchOf(events[0])).toMatchObject({ hmac_key_version: 3, external_subject_id: expect.stringMatching(/^v3_[0-9a-f]{64}$/) });
  });
});
