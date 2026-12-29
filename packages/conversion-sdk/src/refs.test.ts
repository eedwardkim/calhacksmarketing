import { hexToBytes } from '@noble/hashes/utils.js';
import { encodeSignedRef, type MintSource, type RegistrySnapshotBody, SIGNED_CLICK_TTL_S } from '@waggle/contracts';
import { describe, expect, it } from 'vitest';
import vectors from '../../../infra/fixtures/golden/ref-vectors.json';
import { canonicalRef, createUnknownRefGuard, evaluateRef, type RefContext, type RefRejectionReason } from './refs';
import { createRegistryView, type RegistryView } from './registry-client';
import { keyEntry, keyring, OTHER_ORG_ID, PLACEMENT_ID, programConfig, randomKey, snapshotBody } from './testing/fixtures';

const REF7 = vectors.ref7;
const MINTED = vectors.ts_unix;
const NOW = new Date((MINTED + 60) * 1000);
const [V1_EDGE, V2_NURTURE, V3_ORIGIN] = vectors.vectors.map((vector) => vector.signed_ref) as [string, string, string];
const edgeKey = hexToBytes(vectors.test_edge_key_hex);
const originKey = hexToBytes(vectors.test_origin_key_hex);

const iso = (unix: number) => new Date(unix * 1000).toISOString();
const activeEntry = (is_nurture = false) => ({ ref_code: REF7, placement_ref_id: PLACEMENT_ID, is_nurture, version: 1 });
const retiredEntry = (retired_at: string) => ({ ref_code: REF7, placement_ref_id: PLACEMENT_ID, retired_at });

/** A snapshot confirmed `ageS` seconds before NOW that holds the edge key of the golden vectors. */
function registry(overrides: Partial<RegistrySnapshotBody> = {}, ageS = 0): RegistryView {
  const body = snapshotBody({ edge_verify_keys: [{ kid: vectors.kid, ...keyEntry(edgeKey) }], ...overrides });
  return createRegistryView({ ...body, signature: 'A'.repeat(86) }, new Date(NOW.getTime() - ageS * 1000));
}

function context(overrides: Partial<RefContext> = {}): RefContext {
  return { config: programConfig(), registry: registry({ active: [activeEntry()] }), originKeys: keyring(vectors.kid, originKey), now: NOW, ...overrides };
}

function mint(mintSource: MintSource, key: Uint8Array, overrides: Partial<Parameters<typeof encodeSignedRef>[0]> = {}): string {
  return encodeSignedRef({
    orgId: vectors.org_id, ref7: REF7, mintSource, kid: vectors.kid, key, tsUnix: MINTED, isNurture: false, clickId: vectors.click_id, ...overrides,
  });
}

function reasonOf(raw: string, refContext: RefContext, arrivedAt?: Date): RefRejectionReason | 'accepted' {
  const decision = evaluateRef(raw, refContext, arrivedAt);
  return decision.accepted ? 'accepted' : decision.reason;
}

describe('evaluateRef with signed refs', () => {
  it('verifies edge refs with the snapshot keys and origin refs with the origin keyring', () => {
    const common = { accepted: true, ref7: REF7, clickId: vectors.click_id, isNurture: false, registryStatus: 'verified', placementRefId: PLACEMENT_ID };
    expect(evaluateRef(V1_EDGE, context())).toEqual({ ...common, ref: V1_EDGE, integrity: 'signed_click' });
    expect(evaluateRef(V3_ORIGIN, context())).toEqual({ ...common, ref: V3_ORIGIN, integrity: 'origin_signed' });
  });

  it('never accepts one kind of key for the other', () => {
    expect(reasonOf(mint('edge', originKey), context())).toBe('bad_mac');
    expect(reasonOf(mint('origin', edgeKey), context())).toBe('bad_mac');
    expect(reasonOf(V3_ORIGIN, context({ originKeys: undefined }))).toBe('unknown_kid');
  });

  it('is bound to the organization', () => {
    expect(evaluateRef(V1_EDGE, context({ config: programConfig({ orgId: OTHER_ORG_ID }) }))).toEqual({
      accepted: false, reason: 'bad_mac', registryStatus: 'invalid_sig',
    });
  });

  it('ignores keys past verify_until, in the snapshot and in the keyring', () => {
    const verify_until = NOW.toISOString();
    const expiredEdge = registry({ edge_verify_keys: [{ kid: vectors.kid, ...keyEntry(edgeKey, { verify_until }) }] });
    expect(reasonOf(V1_EDGE, context({ registry: expiredEdge }))).toBe('unknown_kid');
    expect(reasonOf(V3_ORIGIN, context({ originKeys: keyring(vectors.kid, originKey, { verify_until }) }))).toBe('unknown_kid');
  });

  it('accepts a ref up to exactly 60 days after it was minted', () => {
    const at = (age: number) => context({ now: new Date((MINTED + age) * 1000) });
    const fresh = (age: number) => ({ ...at(age), registry: createRegistryView(registry({ active: [activeEntry()] }).snapshot, at(age).now) });
    expect(reasonOf(V1_EDGE, fresh(SIGNED_CLICK_TTL_S))).toBe('accepted');
    expect(evaluateRef(V1_EDGE, fresh(SIGNED_CLICK_TTL_S + 1))).toEqual({ accepted: false, reason: 'expired', registryStatus: 'expired' });
  });

  it.each(vectors.rejections)('rejects $name', ({ signed_ref, code }) => {
    expect(evaluateRef(signed_ref, context())).toEqual({ accepted: false, reason: code, registryStatus: 'invalid_sig' });
  });

  it('does not repair look-alike characters in a signed ref', () => {
    expect(reasonOf(V1_EDGE.toLowerCase(), context())).toBe('malformed');
  });

  it('takes the nurture flag from the active entry, and from the ref when the snapshot does not know it', () => {
    const nurture = (ref: string, view: RegistryView) => {
      const decision = evaluateRef(ref, context({ registry: view }));
      return decision.accepted && decision.isNurture;
    };
    expect(nurture(V2_NURTURE, registry({ active: [activeEntry(false)] }))).toBe(false);
    expect(nurture(V1_EDGE, registry({ active: [activeEntry(true)] }))).toBe(true);
    expect(nurture(V2_NURTURE, registry())).toBe(true);
    expect(nurture(V1_EDGE, registry())).toBe(false);
  });
});

describe('evaluateRef with bare refs', () => {
  it('returns the canonical ref without a click id', () => {
    expect(evaluateRef(REF7.toLowerCase(), context({ registry: registry({ active: [activeEntry(true)] }) }))).toEqual({
      accepted: true, ref: REF7, ref7: REF7, clickId: null, isNurture: true, integrity: 'registry_bare', registryStatus: 'verified',
      placementRefId: PLACEMENT_ID,
    });
  });

  it.each<[string, RefRejectionReason]>([
    ['', 'malformed'], ['7K3QXM', 'malformed'], ['7K3QXMU', 'malformed'], [`${REF7} `, 'malformed'], ['7K3QXM0', 'bad_checksum'],
  ])('rejects %j as %s', (raw, reason) => {
    expect(evaluateRef(raw, context())).toEqual({ accepted: false, reason, registryStatus: 'invalid_sig' });
  });

  it('follows the origin policy on bare refs, which does not touch signed ones', () => {
    const strict = context({ config: programConfig({ allowBareFallback: false }) });
    expect(evaluateRef(REF7, strict)).toEqual({ accepted: false, reason: 'bare_ref_disabled', registryStatus: 'unverified' });
    expect(reasonOf(V1_EDGE, strict)).toBe('accepted');
  });
});

describe('retirement', () => {
  const retiredAt = (unix: number, overrides: Partial<RegistrySnapshotBody> = {}) =>
    context({ registry: registry({ retired: [retiredEntry(iso(unix))], ...overrides }) });

  it.each([['edge', V1_EDGE], ['origin', V3_ORIGIN]])('compares an %s ref by its mint time, inclusive', (_source, ref) => {
    expect(evaluateRef(ref, retiredAt(MINTED))).toEqual({ accepted: false, reason: 'retired', registryStatus: 'retired' });
    expect(reasonOf(ref, retiredAt(MINTED - 1))).toBe('retired');
    // Minted before the retirement, although it is presented after it.
    expect(evaluateRef(ref, retiredAt(MINTED + 1))).toMatchObject({ accepted: true, registryStatus: 'verified', placementRefId: PLACEMENT_ID });
  });

  it('compares a bare ref by its arrival time, inclusive', () => {
    const refContext = retiredAt(MINTED);
    expect(reasonOf(REF7, refContext, new Date(MINTED * 1000))).toBe('retired');
    expect(reasonOf(REF7, refContext, new Date(MINTED * 1000 - 1))).toBe('accepted');
    expect(reasonOf(REF7, refContext)).toBe('retired'); // arrives now
  });

  it('wins over an active entry and over a snapshot that is too old', () => {
    expect(reasonOf(V1_EDGE, retiredAt(MINTED, { active: [activeEntry()] }))).toBe('retired');
    const stale = context({ registry: registry({ retired: [retiredEntry(iso(MINTED))] }, 100_000) });
    expect([reasonOf(V1_EDGE, stale), reasonOf(REF7, stale)]).toEqual(['retired', 'retired']);
  });

  it('is only reported for a ref whose signature is genuine', () => {
    expect(reasonOf(mint('edge', randomKey()), retiredAt(MINTED))).toBe('bad_mac');
  });

  it('reads retired_at with an offset', () => {
    const retired_at = new Date(MINTED * 1000 + 2 * 3_600_000).toISOString().replace('Z', '+02:00');
    expect(reasonOf(V1_EDGE, context({ registry: registry({ retired: [retiredEntry(retired_at)] }) }))).toBe('retired');
  });
});

describe('refs the snapshot does not know', () => {
  const unknown = (ageS: number) => context({ registry: registry({}, ageS) });

  it.each([0, 900, 901, 3600])('are accepted unverified at a snapshot age of %i s', (ageS) => {
    for (const ref of [REF7, V1_EDGE, V3_ORIGIN]) {
      expect(evaluateRef(ref, unknown(ageS))).toMatchObject({ accepted: true, registryStatus: 'unverified', placementRefId: null });
    }
  });

  it('are refused after 3600 s when bare and after 86400 s when signed', () => {
    expect(evaluateRef(REF7, unknown(3601))).toEqual({ accepted: false, reason: 'snapshot_too_old', registryStatus: 'unverified' });
    expect([V1_EDGE, V3_ORIGIN].map((ref) => reasonOf(ref, unknown(86_400)))).toEqual(['accepted', 'accepted']);
    expect([V1_EDGE, V3_ORIGIN].map((ref) => reasonOf(ref, unknown(86_401)))).toEqual(['snapshot_too_old', 'snapshot_too_old']);
  });

  it('do not take known refs down with them when the snapshot is old', () => {
    const old = context({ registry: registry({ active: [activeEntry()] }, 1_000_000) });
    expect([REF7, V1_EDGE, V3_ORIGIN].map((ref) => reasonOf(ref, old))).toEqual(['accepted', 'accepted', 'accepted']);
  });

  it('are all refused without a snapshot', () => {
    const none = context({ registry: null });
    expect([REF7, V1_EDGE, V3_ORIGIN].map((ref) => reasonOf(ref, none))).toEqual(['snapshot_too_old', 'snapshot_too_old', 'snapshot_too_old']);
    expect(reasonOf(mint('origin', randomKey()), none)).toBe('bad_mac');
  });
});

describe('canonicalRef', () => {
  it('normalizes bare refs and leaves signed refs as they are', () => {
    expect([REF7.toLowerCase(), V1_EDGE].map(canonicalRef)).toEqual([REF7, V1_EDGE]);
    expect(['', '7K3QXM0', V1_EDGE.toLowerCase(), vectors.rejections[0]!.signed_ref].map(canonicalRef)).toEqual([null, null, null, null]);
  });
});

describe('createUnknownRefGuard', () => {
  const start = Date.parse('2026-10-01T12:00:00Z');
  const times = <T>(count: number, run: (index: number) => T) => Array.from({ length: count }, (_, index) => run(index));

  it('allows 10 refs per minute and address', () => {
    let now = start;
    const guard = createUnknownRefGuard({ now: () => new Date(now) });
    expect(times(11, () => guard.allow('a.example', 'ip-1'))).toEqual([...times(10, () => true), false]);
    expect(guard.allow('b.example', 'ip-1')).toBe(false);
    expect(guard.allow('a.example', 'ip-2')).toBe(true);
    now += 59_999;
    expect(guard.allow('a.example', 'ip-1')).toBe(false);
    now += 1;
    expect(guard.allow('a.example', 'ip-1')).toBe(true);
  });

  it('allows 60 refs per minute and host, whoever sends them', () => {
    const guard = createUnknownRefGuard({ now: () => new Date(start) });
    expect(times(60, (index) => guard.allow('a.example', index % 2 === 0 ? null : `ip-${index}`))).not.toContain(false);
    expect([guard.allow('a.example', null), guard.allow('a.example', 'ip-new'), guard.allow('b.example', null)]).toEqual([false, false, true]);
  });

  it('does not let one refused address use up the allowance of the host', () => {
    const guard = createUnknownRefGuard({ now: () => new Date(start) });
    times(500, () => guard.allow('a.example', 'ip-1'));
    expect(times(50, () => guard.allow('a.example', null))).not.toContain(false);
    expect(guard.allow('a.example', null)).toBe(false);
  });

  it('stops tracking invented hosts but keeps serving known ones', () => {
    const guard = createUnknownRefGuard({ now: () => new Date(start) });
    guard.allow('a.example', null);
    const answers = times(1000, (index) => guard.allow(`host-${index}.example`, null));
    expect(answers.filter(Boolean)).toHaveLength(255);
    expect(guard.allow('a.example', null)).toBe(true);
  });
});
