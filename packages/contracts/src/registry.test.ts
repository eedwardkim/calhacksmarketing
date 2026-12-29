import { describe, expect, it } from 'vitest';
import { SignedRegistrySnapshotSchema } from './registry';

const ID = '01940000-0000-7000-8000-000000000001';
const NOW = '2026-10-01T00:00:00Z';
const randomB64 = (length: number) => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(length))));

const snapshot = {
  snapshot_version: 3,
  program_key: 'summit-2027',
  org_id: ID,
  issued_at: NOW,
  signing_kid: 1,
  active: [{ ref_code: '7K3QXMT', placement_ref_id: ID, is_nurture: false, version: 1 }],
  retired: [{ ref_code: '7K3QXMT', placement_ref_id: ID, retired_at: NOW }],
  edge_verify_keys: [{ kid: 1, key_b64: randomB64(32), valid_from: NOW, verify_until: null }],
  signature: randomB64(64),
};
const ok = (overrides: object) => SignedRegistrySnapshotSchema.safeParse({ ...snapshot, ...overrides }).success;

describe('signed registry snapshot', () => {
  it('accepts the frozen shape', () => {
    expect(ok({})).toBe(true);
  });

  it.each(['privacy_mode', 'cookie_mode', 'allow_bare_fallback'])('cannot carry %s to an origin', (field) => {
    expect(ok({ [field]: true })).toBe(false);
  });

  it('requires a 64-byte signature and 32-byte verification keys', () => {
    expect(ok({ signature: randomB64(32) })).toBe(false);
    expect(ok({ signature: undefined })).toBe(false);
    expect(ok({ edge_verify_keys: [{ ...snapshot.edge_verify_keys[0], key_b64: randomB64(16) }] })).toBe(false);
  });
});
