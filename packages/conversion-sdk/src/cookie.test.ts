import { COOKIE_MAX_BYTES, encodeSignedRef, generateClickId, generateRef7, type HmacKeyring } from '@waggle/contracts';
import { describe, expect, it } from 'vitest';
import { toBase64Url } from './bytes';
import {
  clearCookieHeader, cookieAllowed, cookieTarget, openCookie, readCookie, sealCookie, sendsGpc, setCookieHeader,
} from './cookie';
import type { PendingRefs, Slot } from './slots';
import {
  keyEntry, keyring, ORG_ID, OTHER_ORG_ID, OTHER_PROGRAM_ID, PROGRAM_ID, programConfig, randomKey, webCryptoHmac,
} from './testing/fixtures';

const NOW = new Date('2026-10-01T12:00:00Z');
const SCOPE = { orgId: ORG_ID, programId: PROGRAM_ID };
const key = randomKey();
const ring = keyring(5, key);

function signedRef(): string {
  return encodeSignedRef({
    orgId: ORG_ID, ref7: generateRef7(), mintSource: 'edge', kid: 1, key: randomKey(),
    tsUnix: NOW.getTime() / 1000, isNurture: false, clickId: generateClickId(),
  });
}

function slot(carried_by: Slot['carried_by'] = 'url'): Slot {
  return { ref: signedRef(), via: signedRef(), arrived_at: '2026-10-01T11:59:59.123456Z', carried_by };
}

const pending: PendingRefs = { first: slot(), last_acq: slot(), nurture_last: null };

/** Seals any payload with a valid MAC, computed without the code under test. */
async function seal(payload: unknown, macKey = key, scope = SCOPE): Promise<string> {
  const text = toBase64Url(new TextEncoder().encode(typeof payload === 'string' ? payload : JSON.stringify(payload)));
  const mac = await webCryptoHmac(macKey, ['waggle.cookie.v1', scope.orgId, scope.programId, text].join('\u0000'));
  return `${text}.${toBase64Url(mac)}`;
}

describe('cookie envelope', () => {
  it('has exactly the payload and MAC of the specification', async () => {
    const value = sealCookie(pending, SCOPE, ring, NOW);
    expect(value).toBe(await seal({ v: 1, kid: 5, ...pending }));
    expect(sealCookie(pending, { orgId: ORG_ID.toUpperCase(), programId: PROGRAM_ID.toUpperCase() }, ring, NOW)).toBe(value);
  });

  it('opens what it sealed', async () => {
    expect(openCookie(sealCookie(pending, SCOPE, ring, NOW), SCOPE, ring, NOW)).toEqual(pending);
    expect(openCookie(await seal({ v: 1, kid: 5, ...pending }), SCOPE, ring, NOW)).toEqual(pending);
  });

  it('fits three full slots with relays into the size limit', () => {
    const full = { first: slot('login_state'), last_acq: slot('login_state'), nurture_last: slot('login_state') };
    const value = sealCookie(full, SCOPE, keyring(255), NOW);
    expect(value.length).toBeLessThanOrEqual(COOKIE_MAX_BYTES);
  });

  it('refuses to seal a field that is not part of a slot', () => {
    const withUser = { ...pending, first: { ...slot(), user_id: 'user-42' } } as PendingRefs;
    expect(() => sealCookie(withUser, SCOPE, ring, NOW)).toThrow();
  });

  it('opens a cookie of the previous key until verify_until', () => {
    const until = '2026-12-01T00:00:00Z';
    const value = sealCookie(pending, SCOPE, ring, NOW);
    const rotated: HmacKeyring = { active_kid: 6, keys: { '5': keyEntry(key, { verify_until: until }), '6': keyEntry() } };
    expect(openCookie(value, SCOPE, rotated, new Date(Date.parse(until) - 1000))).toEqual(pending);
    expect(openCookie(value, SCOPE, rotated, new Date(until))).toBeNull();
  });

  it('refuses to seal with an expired active key', () => {
    expect(() => sealCookie(pending, SCOPE, keyring(5, key, { verify_until: NOW.toISOString() }), NOW)).toThrow('not usable');
  });
});

describe('openCookie rejects', () => {
  const value = sealCookie(pending, SCOPE, ring, NOW);
  const [payload, mac] = value.split('.') as [string, string];
  const open = (candidate: string, scope = SCOPE, keys: HmacKeyring | undefined = ring) => openCookie(candidate, scope, keys, NOW);

  it('a changed payload', () => {
    const changed = toBase64Url(new TextEncoder().encode(JSON.stringify({ v: 1, kid: 5, ...pending, first: null })));
    expect(open(`${changed}.${mac}`)).toBeNull();
  });

  it('a changed, truncated or missing MAC', () => {
    const flipped = (mac.startsWith('A') ? 'B' : 'A') + mac.slice(1);
    for (const other of [flipped, mac.slice(0, 40), '']) expect(open(`${payload}.${other}`)).toBeNull();
    expect(open(payload)).toBeNull();
  });

  it('a cookie of another organization or program', () => {
    expect(open(value, { ...SCOPE, orgId: OTHER_ORG_ID })).toBeNull();
    expect(open(value, { ...SCOPE, programId: OTHER_PROGRAM_ID })).toBeNull();
  });

  it('a kid that names another key, or none', async () => {
    const both: HmacKeyring = { active_kid: 5, keys: { '5': keyEntry(key), '6': keyEntry() } };
    const relabelled = await seal({ v: 1, kid: 6, ...pending });
    expect(open(relabelled, SCOPE, both)).toBeNull();
    expect(open(relabelled)).toBeNull();
    expect(openCookie(value, SCOPE, undefined, NOW)).toBeNull();
  });

  it('an oversized value, even with a valid MAC', async () => {
    const padded = await seal(JSON.stringify({ v: 1, kid: 5, ...pending }) + ' '.repeat(COOKIE_MAX_BYTES));
    expect(open(padded)).toBeNull();
    expect(open(await seal(`${JSON.stringify({ v: 1, kid: 5, ...pending })} `))).toEqual(pending);
  });

  it.each<[string, unknown]>([
    ['an unknown version', { v: 2, kid: 5, ...pending }],
    ['an extra field', { v: 1, kid: 5, ...pending, user_id: 'user-42' }],
    ['a missing role', { v: 1, kid: 5, first: null, last_acq: null }],
    ['a slot with an extra field', { v: 1, kid: 5, ...pending, first: { ...slot(), extra: 1 } }],
    ['a malformed ref', { v: 1, kid: 5, ...pending, first: { ...slot(), ref: 'nonsense' } }],
    ['a kid that is not a number', { v: 1, kid: '5', ...pending }],
    ['a payload that is not an object', 'null'],
    ['a payload that is not JSON', '{'],
  ])('%s with a valid MAC', async (_name, content) => {
    expect(open(await seal(content))).toBeNull();
  });

  it('every other spelling of the same bytes', () => {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    // 32 bytes leave two unused bits in the last of 43 characters.
    const respelled = mac.slice(0, -1) + alphabet.charAt(alphabet.indexOf(mac.slice(-1)) + 1);
    for (const other of [respelled, `${mac}=`, `${mac}.`, `${mac}.x`, ` ${mac}`]) expect(open(`${payload}.${other}`)).toBeNull();
  });

  it.each(['', '.', '..', 'a.b', '%'])('the garbage value %j', (garbage) => {
    expect(open(garbage)).toBeNull();
  });
});

describe('cookie headers', () => {
  const production = cookieTarget(programConfig(), { nodeEnv: 'production', hostname: 'localhost' });

  it('names the cookie after hashes of the organization and the program', () => {
    expect(production).toEqual({ name: expect.stringMatching(/^__Host-w_e1fa9113_[0-9a-f]{8}_ref$/), secure: true });
    const other = cookieTarget(programConfig({ programId: OTHER_PROGRAM_ID }), { nodeEnv: 'production', hostname: 'localhost' });
    expect(other.name).not.toBe(production.name);
  });

  it('uses the development name only on localhost outside production', () => {
    const local = cookieTarget(programConfig(), { nodeEnv: 'development', hostname: 'localhost' });
    expect(local).toEqual({ name: production.name.replace('__Host-w_', 'w_dev_'), secure: false });
    for (const hostname of ['127.0.0.1', 'app.localhost', 'origin.example']) {
      expect(cookieTarget(programConfig(), { nodeEnv: 'development', hostname })).toEqual(production);
    }
  });

  it('sets and clears with the exact attributes and no Domain', () => {
    const attributes = 'Path=/; Secure; HttpOnly; SameSite=Lax';
    expect(setCookieHeader('a.b', production)).toBe(`${production.name}=a.b; ${attributes}; Max-Age=5184000`);
    expect(clearCookieHeader(production)).toBe(`${production.name}=; ${attributes}; Max-Age=0`);
  });

  it('drops only Secure in development', () => {
    expect(setCookieHeader('a.b', { name: 'w_dev_x', secure: false })).toBe(
      'w_dev_x=a.b; Path=/; HttpOnly; SameSite=Lax; Max-Age=5184000',
    );
  });

  it('reads its value back from a request header', () => {
    expect(readCookie('theme=dark; ref=a.b-_; other=1', 'ref')).toBe('a.b-_');
    expect(readCookie('ref=', 'ref')).toBe('');
    expect(readCookie('xref=1; ref_2=2; theme=ref=3', 'ref')).toBeNull();
    expect(readCookie(null, 'ref')).toBeNull();
  });
});

describe('cookieAllowed', () => {
  const visitor = { gpc: false, consent: false };
  const manifest = programConfig().manifest;

  it('needs M2, an enabled cookie mode and the capability', () => {
    expect(cookieAllowed(programConfig(), visitor)).toBe(true);
    expect(cookieAllowed(programConfig({ privacyMode: 'M0' }), visitor)).toBe(false);
    expect(cookieAllowed(programConfig({ privacyMode: 'M1' }), visitor)).toBe(false);
    expect(cookieAllowed(programConfig({ cookieMode: 'off' }), { gpc: false, consent: true })).toBe(false);
    expect(cookieAllowed(programConfig({ manifest: { ...manifest, supports_first_party_cookie: false } }), visitor)).toBe(false);
  });

  it('is locked off for an under-18 audience whatever the program says', () => {
    const minors = programConfig({ manifest: { ...manifest, audience_age_policy: 'under_18_forced_m0' } });
    expect(cookieAllowed(minors, { gpc: false, consent: true })).toBe(false);
  });

  it('waits for consent and honours Global Privacy Control when consent-gated', () => {
    const gated = programConfig({ cookieMode: 'consent_gated' });
    const gpc = sendsGpc(new Headers({ 'sec-gpc': '1' }));
    expect(cookieAllowed(gated, { gpc: false, consent: false })).toBe(false);
    expect(cookieAllowed(gated, { gpc: false, consent: true })).toBe(true);
    expect(cookieAllowed(gated, { gpc, consent: true })).toBe(false);
  });

  it('reads Sec-GPC as a signal only when it is 1', () => {
    expect([{}, { 'Sec-GPC': '0' }, { 'Sec-GPC': 'true' }, { 'Sec-GPC': '1' }].map((init) => sendsGpc(new Headers(init as Record<string, string>)))).toEqual([
      false, false, false, true,
    ]);
  });
});
