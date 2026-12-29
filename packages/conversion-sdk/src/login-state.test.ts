import { encodeNextParam, generateRef7 } from '@waggle/contracts';
import { describe, expect, it } from 'vitest';
import type { VisitorDeps, VisitorRequest } from './carriers';
import { capturePendingRefs, parseLoginState } from './login-state';
import type { PendingRefs, Slot } from './slots';
import { randomKey } from './testing/fixtures';
import { active, createBrowser, createOrigin, FULL_MANIFEST, ORIGIN, retired, START } from './testing/origin';

const [REF, OTHER, NURTURE] = Array.from({ length: 3 }, () => generateRef7()) as [string, string, string];
const EMPTY: PendingRefs = { first: null, last_acq: null, nurture_last: null };
const REGISTRY = { active: [active(REF), active(OTHER), active(NURTURE, true)] };

const setup = (config = {}) => createOrigin(REGISTRY, config);
const page = (path: string, headers: Record<string, string> = {}): VisitorRequest => ({ url: `${ORIGIN}${path}`, headers: new Headers(headers) });
const captured = (ref: string, ageMs = 0, via: string | null = null): Slot => ({
  ref, via, arrived_at: new Date(START - ageMs).toISOString(), carried_by: 'login_state',
});

describe('capturePendingRefs', () => {
  it('takes ref and via from the URL of the login page', () => {
    const slot = captured(REF, 0, OTHER);
    expect(capturePendingRefs({ request: page(`/login?ref=${REF}&via=${OTHER}`) }, setup().deps)).toEqual({ first: slot, last_acq: slot, nurture_last: null });
  });

  it('finds the ref inside next=, which was encoded once', () => {
    const origin = setup();
    const ref = origin.signed(REF, 'edge');
    const next = encodeNextParam(`/apply?tab=1&ref=${ref}&via=${OTHER}`);
    expect(capturePendingRefs({ request: page(`/login?next=${next}`) }, origin.deps).last_acq).toEqual(captured(ref, 0, OTHER));
  });

  it.each([
    ['unsafe', `next=${encodeURIComponent(`//evil.example/?ref=${REF}`)}`],
    ['repeated', `next=${encodeURIComponent(`/a?ref=${REF}`)}&next=${encodeURIComponent('/b')}`],
    ['encoded twice', `next=${encodeURIComponent(encodeURIComponent(`/a?ref=${REF}`))}`],
  ])('ignores a next= that is %s', (_name, query) => {
    expect(capturePendingRefs({ request: page(`/login?${query}`) }, setup().deps)).toEqual(EMPTY);
  });

  it('merges the cookie and an earlier capture, and keeps the arrival times', async () => {
    const origin = setup();
    const browser = createBrowser(origin);
    await browser.open(`/apply?ref=${REF}`);
    origin.advance(60_000);
    const earlier = captured(NURTURE, 5000);
    const request = page(`/login?ref=${OTHER}`, { Cookie: browser.cookie() ?? '' });
    expect(capturePendingRefs({ request, loginState: { ...EMPTY, first: earlier, nurture_last: earlier } }, origin.deps)).toEqual({
      first: earlier, last_acq: captured(OTHER, -60_000), nurture_last: earlier,
    });
    expect(capturePendingRefs({ request: page('/login', { Cookie: browser.cookie() ?? '' }) }, origin.deps).first).toEqual(captured(REF));
  });

  it('leaves out refs that can never bind', () => {
    const origin = setup();
    origin.publish({ ...REGISTRY, retired: [retired(OTHER)] });
    const { deps } = origin;
    for (const ref of [OTHER, 'nonsense', origin.signed(REF, 'edge', { ageS: 5_184_001 }), origin.signed(REF, 'edge', { key: randomKey() })]) {
      expect(capturePendingRefs({ request: page(`/login?ref=${ref}`) }, deps)).toEqual(EMPTY);
    }
  });

  it('keeps a ref that cannot be checked right now, because binding checks it again', () => {
    const origin = setup();
    const ref = origin.signed(NURTURE, 'edge', { isNurture: true });
    origin.publish(null);
    expect(capturePendingRefs({ request: page(`/login?ref=${ref}`) }, origin.deps)).toEqual({ first: captured(ref), last_acq: null, nurture_last: captured(ref) });
  });

  it('works without cookies in M1', () => {
    const { deps } = setup({ privacyMode: 'M1', cookieMode: 'off' });
    expect(capturePendingRefs({ request: page(`/login?ref=${REF}`) }, deps).first).toEqual(captured(REF));
  });

  it.each<[string, Partial<VisitorDeps['config']>]>([
    ['M0', { privacyMode: 'M0', cookieMode: 'off' }],
    ['a program without the capability', { manifest: { ...FULL_MANIFEST, supports_login_state_carry: false } }],
    ['an under-18 audience', { manifest: { ...FULL_MANIFEST, audience_age_policy: 'under_18_forced_m0' } }],
  ])('captures nothing for %s', (_name, config) => {
    const loginState = { ...EMPTY, first: captured(REF), last_acq: captured(REF) };
    expect(capturePendingRefs({ request: page(`/login?ref=${REF}`), loginState }, setup(config).deps)).toEqual(EMPTY);
  });
});

describe('parseLoginState', () => {
  it('reads back a capture after a trip through JSON', () => {
    const state = capturePendingRefs({ request: page(`/login?ref=${REF}&via=${OTHER}`) }, setup().deps);
    expect(parseLoginState(JSON.parse(JSON.stringify(state)))).toEqual(state);
    expect(parseLoginState(EMPTY)).toEqual(EMPTY);
  });

  it('marks every slot as carried by the login state', () => {
    expect(parseLoginState({ ...EMPTY, first: { ...captured(REF), carried_by: 'url' } })?.first).toEqual(captured(REF));
  });

  it.each<[string, unknown]>([
    ['nothing', null],
    ['text', JSON.stringify(EMPTY)],
    ['a missing role', { first: null, last_acq: null }],
    ['an extra field', { ...EMPTY, user_id: 'user-42' }],
    ['a slot with an extra field', { ...EMPTY, first: { ...captured(REF), email: 'person@example.invalid' } }],
    ['a malformed ref', { ...EMPTY, first: captured('nonsense') }],
    ['a time without a zone', { ...EMPTY, first: { ...captured(REF), arrived_at: '2026-10-01T12:00:00' } }],
  ])('refuses %s', (_name, json) => {
    expect(parseLoginState(json)).toBeNull();
  });
});
