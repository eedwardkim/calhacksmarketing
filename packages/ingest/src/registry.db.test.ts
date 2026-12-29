import { ed25519 } from '@noble/curves/ed25519.js';
import { SignedRegistrySnapshotSchema } from '@waggle/contracts/registry';
import canonicalize from 'canonicalize';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { buildSignedSnapshot, findProgramId, matchesEtag, type RegistryEnv, registrySnapshotEtag } from './registry';
import { createIngestHarness, type IngestHarness, loadTenant } from './testing/harness';

const demo = loadTenant('org_hive_demo');
const other = loadTenant('org_non_hive');
const seed = randomBytes(32);
const NOW = new Date('2026-12-01T00:00:00.500Z');
let h: IngestHarness;
let env: RegistryEnv;

beforeAll(async () => {
  h = await createIngestHarness(inject('templateDatabase'), [demo, other]);
  env = { REGISTRY_SIGNING_KID: 3, REGISTRY_SIGNING_PRIVATE_KEY_B64: seed.toString('base64'), CLICK_REF_EDGE_KEYS_JSON: h.env.CLICK_REF_EDGE_KEYS_JSON };
});
afterAll(() => h.close());

const build = (orgId = demo.orgId, programKey = demo.programKey, over: { env?: RegistryEnv; now?: Date } = {}) =>
  buildSignedSnapshot({ db: h.db, env: over.env ?? env, now: () => over.now ?? NOW }, orgId, programKey);

describe('registry snapshot', () => {
  it('is signed with Ed25519 over the canonical body', async () => {
    const snapshot = await build();
    expect(SignedRegistrySnapshotSchema.safeParse(snapshot).success).toBe(true);
    const { signature, ...body } = snapshot;
    // Reversed key order: only the canonical form is signed, never the order of the response.
    const shuffled = Object.fromEntries(Object.entries(body).reverse());
    const verify = (value: unknown) => ed25519.verify(Buffer.from(signature, 'base64'), Buffer.from(canonicalize(value) ?? '', 'utf8'), ed25519.getPublicKey(seed));
    expect(verify(shuffled)).toBe(true);
    expect(verify({ ...body, active: [] })).toBe(false);
    expect(snapshot).toMatchObject({
      program_key: demo.programKey, org_id: demo.orgId, signing_kid: 3, issued_at: NOW.toISOString(), snapshot_version: Math.floor(NOW.getTime() / 1000),
      active: [{ ref_code: demo.refCode, placement_ref_id: demo.placementId, is_nurture: false, version: 1 }], retired: [],
    });
    for (const local of ['privacy_mode', 'cookie_mode', 'allow_bare_fallback']) expect(snapshot).not.toHaveProperty(local);
  });

  it('lists only the verification keys of its own organization that are still in use', async () => {
    const ring = env.CLICK_REF_EDGE_KEYS_JSON[demo.orgId]!;
    const entry = ring.keys[String(ring.active_kid)]!;
    const keys = { '1': entry, '2': { ...entry, verify_until: NOW.toISOString() }, '9': { ...entry, verify_until: '2027-01-01T00:00:00Z' } };
    const snapshot = await build(demo.orgId, demo.programKey, { env: { ...env, CLICK_REF_EDGE_KEYS_JSON: { ...env.CLICK_REF_EDGE_KEYS_JSON, [demo.orgId]: { active_kid: 1, keys } } } });
    expect(snapshot.edge_verify_keys.map((key) => key.kid)).toEqual([1, 9]);
    const foreign = Object.values(env.CLICK_REF_EDGE_KEYS_JSON[other.orgId]!.keys).map((key) => key.key_b64);
    expect(snapshot.edge_verify_keys.some((key) => foreign.includes(key.key_b64))).toBe(false);
  });

  it('keeps a retired ref listed well past sixty days and then drops it', async () => {
    await h.sql(demo.orgId, `update placement_ref set status = 'retired', retired_at = '2026-10-02T00:00:00Z' where id = $1`, [demo.placementId]);
    try {
      const after = (days: number) => build(demo.orgId, demo.programKey, { now: new Date(Date.parse('2026-10-02T00:00:00Z') + days * 86_400_000) });
      expect(await after(74)).toMatchObject({ active: [], retired: [{ ref_code: demo.refCode, placement_ref_id: demo.placementId, retired_at: '2026-10-02T00:00:00.000Z' }] });
      expect(await after(91)).toMatchObject({ active: [], retired: [] });
    } finally {
      await h.sql(demo.orgId, `update placement_ref set status = 'active', retired_at = null where id = $1`, [demo.placementId]);
    }
  });

  it('never crosses tenants', async () => {
    await expect(build(demo.orgId, other.programKey)).rejects.toMatchObject({ name: 'ProgramNotFoundError' });
    expect(await findProgramId(h.db, demo.orgId, other.programKey)).toBeNull();
    expect(await findProgramId(h.db, other.orgId, other.programKey)).toBe(other.programId);
  });
});

describe('entity tag', () => {
  it('changes with the content and not with the time of issue', async () => {
    const first = await build();
    const later = await build(demo.orgId, demo.programKey, { now: new Date(NOW.getTime() + 60_000) });
    expect(later.signature).not.toBe(first.signature);
    expect(registrySnapshotEtag(later)).toBe(registrySnapshotEtag(first));
    expect(registrySnapshotEtag(first)).toMatch(/^"[0-9a-f]{64}"$/);
    expect(registrySnapshotEtag({ ...first, active: [] })).not.toBe(registrySnapshotEtag(first));
  });

  it('matches lists, weak tags and the wildcard', () => {
    expect(matchesEtag('"a", W/"b"', '"b"')).toBe(true);
    expect(matchesEtag('*', '"b"')).toBe(true);
    expect(matchesEtag('"a"', '"b"')).toBe(false);
    expect(matchesEtag(null, '"b"')).toBe(false);
  });
});
