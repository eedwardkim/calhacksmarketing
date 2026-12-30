import { API_KEY_SCOPES, type ApiKeyScope, ApiKeySettingsSchema } from '@waggle/contracts';
import { withTenantTx } from '@waggle/db';
import { inTenant, pgFailure } from '@waggle/db/testing/seed';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { openSigningSecret, verifyApiKey } from './api-key';
import { createApiKey, type CreateApiKeyInput, listApiKeys, revokeApiKey } from './api-key-admin';
import { type AuthHarness, CONVERSION_MANIFEST, createAuthHarness, syntheticKeyring } from './testing/harness';

let h: AuthHarness;
const keyring = syntheticKeyring();
beforeAll(async () => {
  h = await createAuthHarness(inject('templateDatabase'));
  for (const tenant of [h.a, h.b]) await h.setManifest(tenant, CONVERSION_MANIFEST);
});
afterAll(() => h?.close());

const create = (input: Partial<CreateApiKeyInput> = {}) =>
  createApiKey(h.db, keyring, { orgId: h.a.orgId, actorUserId: h.a.userId, scope: 'ingest', programId: null, connectorId: h.a.connectionId, expiresAt: null, ...input });
const bad = { ok: false, reason: 'unauthorized' };

describe('api keys', () => {
  it('resolves a new key to its own organization and connection, and opens its signing secret', async () => {
    const { key, token, signingSecret } = await create({ programId: h.a.programId });
    expect(token).toMatch(/^wgk_in_[0-9a-z]{8}_[0-9A-Za-z]{32}$/);
    ApiKeySettingsSchema.parse(key);
    const result = await verifyApiKey(h.db, token, 'ingest');
    if (!result.ok || !result.key.signingSecretEnc) throw new Error('the key did not verify');
    expect(result.key).toMatchObject({ orgId: h.a.orgId, apiKeyId: key.id, scope: 'ingest', programId: h.a.programId, connectorId: h.a.connectionId });
    expect(Buffer.from(openSigningSecret(keyring, result.key, result.key.signingSecretEnc)).equals(signingSecret)).toBe(true);
    expect(() => openSigningSecret(keyring, { ...result.key, orgId: h.b.orgId }, result.key.signingSecretEnc as Uint8Array)).toThrow('authentication');
  });

  it('stores neither the token nor the signing secret in clear, and logs neither', async () => {
    const { key, token, signingSecret } = await create();
    const { rows } = await inTenant(h.migrator, h.a.orgId, () => h.migrator.query(`select to_jsonb(k) as api_key from api_key k where id = $1`, [key.id]));
    const stored = JSON.stringify([rows, await h.auditOf(h.a), await withTenantTx(h.db, h.a.orgId, (trx) => listApiKeys(trx, h.a.orgId))]);
    for (const secret of [token, token.slice(-32), Buffer.from(signingSecret).toString('hex'), Buffer.from(signingSecret).toString('base64url')]) {
      expect(stored).not.toContain(secret);
    }
    expect((await h.auditOf(h.a)).at(-1)).toMatchObject({ action: 'api_key.created', target_type: 'api_key', target_id: key.id });
  });

  it('refuses wrong, foreign-scope, expired, revoked and suspended keys', async () => {
    const { key, token } = await create();
    const altered = token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A');
    for (const candidate of [altered, '', 'Bearer x', token.replace('wgk_in_', 'wgk_ei_'), token.replace('wgk_in_', 'wgk_qy_'), `${token}\n`]) {
      expect(await verifyApiKey(h.db, candidate, 'ingest')).toEqual(bad);
    }
    expect(await verifyApiKey(h.db, token, 'query')).toEqual({ ok: false, reason: 'forbidden_scope' });

    const expiring = await create({ expiresAt: new Date(Date.now() + 60_000) });
    expect((await verifyApiKey(h.db, expiring.token, 'ingest')).ok).toBe(true);
    expect(await verifyApiKey(h.db, expiring.token, 'ingest', new Date(Date.now() + 60_001))).toEqual(bad);

    const setStatus = (status: string) => inTenant(h.migrator, h.a.orgId, () => h.migrator.query('update organization set status = $1', [status]));
    await setStatus('suspended');
    expect(await verifyApiKey(h.db, token, 'ingest')).toEqual(bad);
    await setStatus('active');

    const revoke = () => withTenantTx(h.db, h.a.orgId, (trx) => revokeApiKey(trx, h.a.orgId, key.id, h.a.userId));
    const first = await revoke();
    expect(first.revoked_at).not.toBeNull();
    expect(await verifyApiKey(h.db, token, 'ingest')).toEqual(bad);
    expect((await revoke()).revoked_at).toBe(first.revoked_at);
    expect((await h.auditOf(h.a)).filter((row) => row.target_id === key.id && row.action === 'api_key.revoked')).toHaveLength(1);
  });

  it('keeps tenants apart when listing, revoking and binding', async () => {
    const { key } = await create();
    const other = (await create({ orgId: h.b.orgId, actorUserId: h.b.userId, connectorId: h.b.connectionId })).key;
    const listed = await withTenantTx(h.db, h.b.orgId, (trx) => listApiKeys(trx, h.b.orgId));
    expect(listed.map((entry) => entry.id)).toEqual([other.id]);
    await expect(withTenantTx(h.db, h.b.orgId, (trx) => revokeApiKey(trx, h.b.orgId, key.id, h.b.userId))).rejects.toMatchObject({ code: 'not_found' });
    await expect(create({ connectorId: h.b.connectionId })).rejects.toMatchObject({ code: 'unknown_connection' });
    await expect(create({ programId: h.b.programId })).rejects.toMatchObject({ code: 'unknown_program' });
  });

  it('refuses a binding that ingest would reject later', async () => {
    await expect(create({ connectorId: null })).rejects.toMatchObject({ code: 'connector_required' });
    const programId = uuidv7();
    await inTenant(h.migrator, h.a.orgId, () => h.migrator.query(
      `insert into program (org_id, id, slug, name, timezone, currency, audience_age_policy) values ($1, $2, 'second', 'Second', 'UTC', 'USD', 'adult_18_plus')`, [h.a.orgId, programId]));
    await expect(create({ programId })).rejects.toMatchObject({ code: 'connection_unusable' });
    expect((await create({ scope: 'query', connectorId: null, programId })).key.program_id).toBe(programId);
  });

  it.each([
    ['only provider data', { ...CONVERSION_MANIFEST, data_provenance_class: 'platform_reported' }],
    ['a damaged manifest', { supports_arrival_logging: true }],
  ])('refuses an ingest key, and no other, for a connection with %s', async (_, manifest) => {
    const rows = async () => [await withTenantTx(h.db, h.a.orgId, (trx) => listApiKeys(trx, h.a.orgId)), await h.auditOf(h.a)];
    const before = await rows();
    await h.setManifest(h.a, manifest);
    try {
      await expect(create()).rejects.toMatchObject({ code: 'connection_not_ingest_capable' });
      expect(await rows()).toEqual(before);
      expect((await create({ scope: 'registry' })).key.connector_id).toBe(h.a.connectionId);
    } finally {
      await h.setManifest(h.a, CONVERSION_MANIFEST);
    }
  });

  it('has no edge_ingest scope at any layer', async () => {
    expect(API_KEY_SCOPES).not.toContain('edge_ingest');
    expect((await pgFailure(create({ scope: 'edge_ingest' as ApiKeyScope }))).code).toBe('23514');
  });
});
