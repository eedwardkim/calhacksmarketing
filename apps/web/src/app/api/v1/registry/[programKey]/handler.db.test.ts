import { randomBytes } from 'node:crypto';
import { ed25519 } from '@noble/curves/ed25519.js';
import { createApiKey, mintApiKeyToken } from '@waggle/auth';
import { SignedRegistrySnapshotSchema } from '@waggle/contracts/registry';
import { createRegistrySnapshotPort } from '@waggle/ingest';
import { createIngestHarness, type GoldenTenant, type IngestHarness, loadTenant, randomKeyring } from '@waggle/ingest/testing/harness';
import canonicalize from 'canonicalize';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createRegistryHandler } from './handler';

const demo = loadTenant('org_hive_demo');
const other = loadTenant('org_non_hive');
const seed = randomBytes(32);
let h: IngestHarness;
let get: ReturnType<typeof createRegistryHandler>;

beforeAll(async () => {
  h = await createIngestHarness(inject('templateDatabase'), [demo, other]);
  const env = { REGISTRY_SIGNING_KID: 1, REGISTRY_SIGNING_PRIVATE_KEY_B64: seed.toString('base64'), CLICK_REF_EDGE_KEYS_JSON: h.env.CLICK_REF_EDGE_KEYS_JSON };
  get = createRegistryHandler(() => ({ db: h.db, registry: createRegistrySnapshotPort({ db: h.db, env }) }));
});
afterAll(() => h.close());

const tokenFor = async (tenant: GoldenTenant, programId: string | null, scope: 'registry' | 'ingest' = 'registry') =>
  (await createApiKey(h.db, randomKeyring(), { orgId: tenant.orgId, actorUserId: tenant.userId, scope, programId, connectorId: scope === 'ingest' ? tenant.connectionId : null, expiresAt: null })).token;
const fetchSnapshot = (token: string | null, programKey: string, headers: Record<string, string> = {}) =>
  get(new Request(`https://app.example.invalid/v1/registry/${programKey}`, { headers: { ...(token === null ? {} : { authorization: `Bearer ${token}` }), ...headers } }), { params: Promise.resolve({ programKey }) });

describe('GET /v1/registry/[programKey]', () => {
  it('serves a snapshot whose signature covers the canonical body', async () => {
    const response = await fetchSnapshot(await tokenFor(demo, demo.programId), demo.programKey);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-cache');
    const { signature, ...body } = SignedRegistrySnapshotSchema.parse(await response.json());
    expect(ed25519.verify(Buffer.from(signature, 'base64'), Buffer.from(canonicalize(body) ?? '', 'utf8'), ed25519.getPublicKey(seed))).toBe(true);
    expect(body.org_id).toBe(demo.orgId);
  });

  it('answers 304 without a body until something changes', async () => {
    const token = await tokenFor(demo, null);
    const first = await fetchSnapshot(token, demo.programKey);
    const etag = first.headers.get('etag') ?? '';
    expect(etag).toMatch(/^"[0-9a-f]{64}"$/);
    const again = await fetchSnapshot(token, demo.programKey, { 'if-none-match': `"other", ${etag}` });
    expect(again.status).toBe(304);
    expect(await again.text()).toBe('');
    expect(again.headers.get('etag')).toBe(etag);

    await h.sql(demo.orgId, `update placement_ref set status = 'retired', retired_at = now() where id = $1`, [demo.placementId]);
    try {
      const changed = await fetchSnapshot(token, demo.programKey, { 'if-none-match': etag });
      expect(changed.status).toBe(200);
      expect(await changed.json()).toMatchObject({ active: [], retired: [{ ref_code: demo.refCode }] });
    } finally {
      await h.sql(demo.orgId, `update placement_ref set status = 'active', retired_at = null where id = $1`, [demo.placementId]);
    }
  });

  it('needs a registry key and gives nothing away about other tenants or programs', async () => {
    const bound = await tokenFor(demo, demo.programId);
    const agnostic = await tokenFor(demo, null);
    const sibling = demo.text('program', 'slug', 1);
    const answer = async (response: Promise<Response>) => { const r = await response; return [r.status, ((await r.json()) as { error?: { code: string } }).error?.code]; };
    expect(await answer(fetchSnapshot(null, demo.programKey))).toEqual([401, 'unauthorized']);
    expect(await answer(fetchSnapshot(mintApiKeyToken('registry').token, demo.programKey))).toEqual([401, 'unauthorized']);
    expect(await answer(fetchSnapshot(await tokenFor(demo, null, 'ingest'), demo.programKey))).toEqual([403, 'forbidden_scope']);
    // A sibling program, another tenant's program and a made-up name are indistinguishable.
    for (const programKey of [sibling, other.programKey, 'made-up']) expect(await answer(fetchSnapshot(bound, programKey))).toEqual([403, 'forbidden_scope']);
    for (const programKey of [other.programKey, 'made-up']) expect(await answer(fetchSnapshot(agnostic, programKey))).toEqual([404, 'not_found']);
    expect((await fetchSnapshot(agnostic, sibling)).status).toBe(200);
  });
});
