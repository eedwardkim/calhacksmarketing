import { decodeSignedRef, verifySignedRef } from '@waggle/contracts/ref-codec';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { edgeKeyrings, golden, GOLDEN_NOW_MS, ORG_ID, OTHER_ORG_ID, REF7, V1_EDGE, V2_NURTURE, V3_ORIGIN } from '../test/fixtures';
import { isOwnEdgeRef, mintClickRef } from './click-ref';

const click = { orgId: ORG_ID, ref7: REF7, isNurture: false, nowMs: GOLDEN_NOW_MS };

beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => undefined));
afterEach(() => void vi.restoreAllMocks());

describe('mintClickRef', () => {
  it.each([false, true])('mints a 44-character 0x11 ref (nurture: %s) that verifies under the edge key', (isNurture) => {
    const minted = mintClickRef(edgeKeyrings(), { ...click, isNurture });
    expect(minted?.ref).toMatch(/^7K3QXMT\.[0-9A-HJKMNP-TV-Z]{36}$/);
    expect(minted?.clickId).toMatch(/^[0-7][0-9a-f]{11}$/);
    const verified = verifySignedRef(minted?.ref ?? '', {
      orgId: ORG_ID, nowUnix: GOLDEN_NOW_MS / 1000, expectedMintSource: 'edge', resolveKey: () => Uint8Array.from(Buffer.from(golden.test_edge_key_hex, 'hex')),
    });
    expect(verified).toMatchObject({ ok: true, mintSource: 'edge', kid: golden.kid, isNurture, clickId: minted?.clickId });
  });

  it('gives every click its own id', () => {
    const ids = new Set(Array.from({ length: 200 }, () => mintClickRef(edgeKeyrings(), click)?.clickId));
    expect(ids.size).toBe(200);
  });

  it('finds an organization whose id is written in capitals', () => {
    expect(mintClickRef(edgeKeyrings({}, ORG_ID.toUpperCase()), click)).not.toBeNull();
  });

  const at = (offsetMs: number) => new Date(GOLDEN_NOW_MS + offsetMs).toISOString();
  it.each([
    ['belongs to another organization', edgeKeyrings({}, OTHER_ORG_ID)],
    ['is not valid yet', edgeKeyrings({ valid_from: at(1) })],
    ['stops being valid now', edgeKeyrings({ verify_until: at(0) })],
    ['is not JSON', '{'],
    ['is empty', ''],
  ])('mints nothing when the key %s', (_name, secret) => {
    expect(mintClickRef(secret, click)).toBeNull();
  });

  it.each([
    ['from this moment', { valid_from: at(0) }],
    ['for one more moment', { verify_until: at(1) }],
  ])('uses a key that is valid %s', (_name, window) => {
    expect(mintClickRef(edgeKeyrings(window), click)).not.toBeNull();
  });
});

describe('isOwnEdgeRef', () => {
  it('accepts the golden edge vectors only for their organization', () => {
    for (const ref of [V1_EDGE, V2_NURTURE]) {
      expect(isOwnEdgeRef(edgeKeyrings(), ref, ORG_ID, GOLDEN_NOW_MS)).toBe(true);
      expect(isOwnEdgeRef(edgeKeyrings({}, OTHER_ORG_ID), ref, OTHER_ORG_ID, GOLDEN_NOW_MS)).toBe(false);
    }
  });

  it('refuses an origin ref, a forged signature and an expired one', () => {
    expect(isOwnEdgeRef(edgeKeyrings(), V3_ORIGIN, ORG_ID, GOLDEN_NOW_MS)).toBe(false);
    const forged = V1_EDGE.replace(/ASG$/, 'BSG');
    expect(decodeSignedRef(forged).ok).toBe(true);
    expect(isOwnEdgeRef(edgeKeyrings(), forged, ORG_ID, GOLDEN_NOW_MS)).toBe(false);
    expect(isOwnEdgeRef(edgeKeyrings(), V1_EDGE, ORG_ID, GOLDEN_NOW_MS + 366 * 86_400_000)).toBe(false);
  });
});
