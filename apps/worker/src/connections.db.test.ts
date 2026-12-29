import { parseWorkerEnv, type WorkerEnv } from '@waggle/contracts/env';
import { enqueueWorkerJob, type JsonValue, withTenantTx } from '@waggle/db';
import { loadTenant } from '@waggle/ingest/testing/harness';
import { createVaultPort } from '@waggle/vault';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { createOutbound } from './outbound';
import type { SyncAdapter } from './tasks/connector-sync';
import { syncConnection } from './tasks/connector-sync';
import { rewrapSecrets } from './tasks/vault-rewrap';
import { createWorkerHarness, insertRow, syntheticWrapKey, type WorkerHarness } from './testing/harness';

const demo = loadTenant('org_hive_demo');
const other = loadTenant('org_non_hive');
const { orgId, connectionId } = demo;
const SECRET = 'synthetic-credential-value';
const live = new AbortController().signal;
let h: WorkerHarness;

beforeAll(async () => {
  h = await createWorkerHarness(inject('templateDatabase'), [demo, other]);
});
afterAll(() => h.close());
afterEach(async () => {
  vi.restoreAllMocks();
  for (const tenant of [demo, other]) {
    for (const table of ['connection_secret', 'sync_stream']) await h.sql(tenant.orgId, `delete from ${table}`);
    await h.sql(tenant.orgId, `update connection set status = 'active', last_test_status = null, last_test_at = null, last_error_class = null, last_sync_at = null, config_json = '{}' where id = $1`, [tenant.connectionId]);
    await h.sql(tenant.orgId, `update organization set status = 'active' where id = $1`, [tenant.orgId]);
    await h.setManifest(tenant, {});
  }
  await h.sql(orgId, 'delete from graphile_worker._private_jobs');
});

async function storeSecret(tenant = demo, name = 'api_credential', env: WorkerEnv = h.workerEnv): Promise<void> {
  const aad = { orgId: tenant.orgId, connectionId: tenant.connectionId, secretName: name, provider: 'origin', keyVersion: 1, wrapKeyVersion: env.VAULT_WRAP_PUBLIC_KID };
  // Encrypts with the public key alone, as web does.
  const web = createVaultPort({ env: { VAULT_WRAP_PUBLIC_KEY_B64: env.VAULT_WRAP_PUBLIC_KEY_B64, VAULT_WRAP_PUBLIC_KID: env.VAULT_WRAP_PUBLIC_KID } });
  const envelope = await web.encryptSecret(aad, Buffer.from(SECRET));
  await insertRow(h, tenant.orgId, 'connection_secret', { org_id: tenant.orgId, connection_id: tenant.connectionId, secret_name: name, provider: 'origin', last_four: '****', ...envelope });
}
const connection = async (tenant = demo) => (await h.sql(tenant.orgId, 'select * from connection where id = $1', [tenant.connectionId]))[0]!;
const setConfig = (config: JsonValue) => h.sql(orgId, 'update connection set config_json = $2 where id = $1', [connectionId, JSON.stringify(config)]);

describe('connector.test_connection', () => {
  /** From the queue on, the way web asks for it. */
  async function test(outbound = vi.fn(async () => ({ status: 200, body: '' }))) {
    await withTenantTx(h.db, orgId, (trx) => enqueueWorkerJob(trx, { task: 'connector.test_connection', orgId, payload: { connection_id: connectionId }, jobKey: `connector.test_connection:${connectionId}` }));
    expect(await h.runOnce({ overrides: { outbound } })).toMatchObject({ failed: 0 });
    const { last_test_status, last_test_at, last_error_class } = await connection();
    expect(last_test_at).toBeInstanceOf(Date);
    return { status: last_test_status, error: last_error_class, outbound };
  }

  it('passes when the secrets open and every address answers, and sends no credential along', async () => {
    await storeSecret();
    await setConfig({ origin: { callback_url: 'https://origin.example.invalid/hook' }, label: 'x' });
    const { status, error, outbound } = await test();
    expect([status, error]).toEqual(['ok', null]);
    expect(outbound.mock.calls).toEqual([['https://origin.example.invalid/hook', { method: 'HEAD' }]]);
  });

  it('fails with a class when a secret does not open', async () => {
    await storeSecret(demo, 'api_credential', parseWorkerEnv({ ...h.envSource, ...wrapKeyEnv(1) }));
    expect(await test()).toMatchObject({ status: 'failed', error: 'decrypt_failed' });
  });

  it('fails closed for a manifest that does not parse', async () => {
    await h.sql(orgId, `update connection set capability_manifest_json = '{"supports_arrival_logging": true}' where id = $1`, [connectionId]);
    const { status, error, outbound } = await test();
    expect([status, error]).toEqual(['failed', 'invalid_capability_manifest']);
    expect(outbound).not.toHaveBeenCalled();
  });

  it.each([
    ['a private address', 'https://10.0.0.8/hook', 'private_address'],
    ['the metadata service', 'https://169.254.169.254/latest', 'private_address'],
    ['a name that resolves inward', 'https://rebind.example.invalid/', 'private_address'],
    ['plain http', 'http://origin.example.invalid/', 'invalid_url'],
    ['a name that does not resolve', 'https://nowhere.example.invalid/', 'unresolvable_host'],
  ])('never connects to %s', async (_, url, code) => {
    await setConfig({ endpoint: url });
    const outbound = createOutbound(async (host) => (host.startsWith('rebind') ? ['93.184.216.34', '127.0.0.1'] : host.startsWith('nowhere') ? [] : ['93.184.216.34']));
    expect(await test(outbound as never)).toMatchObject({ status: 'failed', error: code });
  });

  it('reports a target that answers with a server error', async () => {
    await setConfig({ endpoint: 'https://origin.example.invalid/' });
    expect(await test(vi.fn(async () => ({ status: 503, body: '' })))).toMatchObject({ status: 'failed', error: 'target_unavailable' });
  });
});

describe('connector.sync', () => {
  const adapter = (sync: SyncAdapter['sync']): SyncAdapter => ({ connectorType: String(demo.rows('connection')[0]?.connector_type), streams: ['posts'], sync });
  const run = (syncAdapters: readonly SyncAdapter[]) => syncConnection({ ...h.deps, syncAdapters }, { org_id: orgId, connection_id: connectionId }, live);
  const streams = () => h.sql(orgId, 'select stream_key, status, cursor_json, last_error_class, last_success_at from sync_stream');

  it('hands the adapter the opened secrets and its cursor, and moves the cursor only after a success', async () => {
    await storeSecret();
    const seen: unknown[] = [];
    const ok = adapter(async ({ secrets, cursor }) => {
      seen.push([Buffer.from(secrets.get('api_credential')!).toString(), cursor]);
      return { cursor: { page: seen.length } };
    });
    await run([ok]);
    await run([ok]);
    expect(seen).toEqual([[SECRET, {}], [SECRET, { page: 1 }]]);
    expect(await streams()).toMatchObject([{ stream_key: 'posts', status: 'idle', cursor_json: { page: 2 }, last_error_class: null, last_success_at: expect.any(Date) }]);
    expect((await connection()).last_sync_at).toBeInstanceOf(Date);

    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(run([adapter(() => Promise.reject(Object.assign(new Error(SECRET), { name: 'ProviderError' })))])).rejects.toMatchObject({ code: 'ProviderError' });
    expect(await streams()).toMatchObject([{ status: 'error', cursor_json: { page: 2 }, last_error_class: 'ProviderError' }]);
    expect((await connection()).last_error_class).toBe('ProviderError');
  });

  it('says that a connector which is only sent to cannot be synced', async () => {
    await run([]);
    expect(await streams()).toMatchObject([{ stream_key: 'default', status: 'error', last_error_class: 'sync_not_supported' }]);
  });

  it('leaves a disabled connection alone', async () => {
    await h.sql(orgId, `update connection set status = 'disabled' where id = $1`, [connectionId]);
    await run([]);
    expect(await streams()).toEqual([]);
  });
});

/** A new public key for web. The worker's ring keeps the old one until every secret has moved. */
function wrapKeyEnv(kid: number, keep: Record<string, unknown> = {}): Record<string, string> {
  const key = syntheticWrapKey();
  return {
    VAULT_WRAP_PUBLIC_KEY_B64: key.pub_b64, VAULT_WRAP_PUBLIC_KID: String(kid),
    VAULT_WRAP_PRIVATE_KEYS_JSON: JSON.stringify({ active_kid: kid, keys: { ...keep, [String(kid)]: key } }),
  };
}

describe('vault.rewrap', () => {
  const versions = (tenant = demo) => h.sql(tenant.orgId, 'select secret_name, key_version, wrap_key_version from connection_secret order by secret_name');

  it('moves every secret to the new key, one organization after the other, and can then do without the old one', async () => {
    for (const name of ['a', 'b']) await storeSecret(demo, name);
    await storeSecret(other, 'c');
    const rotated = parseWorkerEnv({ ...h.envSource, ...wrapKeyEnv(2, h.workerEnv.VAULT_WRAP_PRIVATE_KEYS_JSON.keys) });
    const deps = { ...h.deps, env: rotated, vault: createVaultPort({ env: rotated }) };
    await rewrapSecrets(deps, {}, live);
    expect(await versions()).toEqual([{ secret_name: 'a', key_version: 1, wrap_key_version: 2 }, { secret_name: 'b', key_version: 1, wrap_key_version: 2 }]);
    expect(await versions(other)).toMatchObject([{ wrap_key_version: 2 }]);

    const { keys } = rotated.VAULT_WRAP_PRIVATE_KEYS_JSON;
    const newOnly = createVaultPort({ env: { ...rotated, VAULT_WRAP_PRIVATE_KEYS_JSON: { active_kid: 2, keys: { 2: keys['2']! } } } });
    let opened: string | undefined;
    const read: SyncAdapter = { connectorType: String(demo.rows('connection')[0]?.connector_type), streams: ['s'], sync: async ({ secrets }) => ((opened = Buffer.from(secrets.get('a')!).toString()), { cursor: {} }) };
    await syncConnection({ ...deps, vault: newOnly, syncAdapters: [read] }, { org_id: orgId, connection_id: connectionId }, live);
    expect(opened).toBe(SECRET);

    const audits = await h.sql(orgId, `select actor_type, target_id, reason, metadata_json from audit_log where action = 'secret.rotated' and reason = 'rewrapped' order by created_at`);
    expect(audits).toMatchObject(['a', 'b'].map((secret_name) => ({ actor_type: 'system', target_id: connectionId, metadata_json: { secret_name, provider: 'origin', key_version: 1, from_wrap_key_version: 1, to_wrap_key_version: 2 } })));
    expect(JSON.stringify(audits)).not.toMatch(/last_four|ciphertext|synthetic-credential/);
    await rewrapSecrets(deps, {}, live); // nothing left to do
    expect(await h.sql(orgId, `select 1 from audit_log where reason = 'rewrapped'`)).toHaveLength(2);
  });

  it('continues past a secret that no key opens, and reports it', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await storeSecret(demo, 'a', parseWorkerEnv({ ...h.envSource, ...wrapKeyEnv(1) }));
    await storeSecret(demo, 'b');
    const rotated = parseWorkerEnv({ ...h.envSource, ...wrapKeyEnv(2, h.workerEnv.VAULT_WRAP_PRIVATE_KEYS_JSON.keys) });
    await expect(rewrapSecrets({ ...h.deps, env: rotated, vault: createVaultPort({ env: rotated }) }, {}, live)).rejects.toMatchObject({ code: 'decrypt_failed' });
    expect((await versions()).map((row) => row.wrap_key_version)).toEqual([1, 2]);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('decrypt_failed'));
  });

  it('refuses a target key that the ring does not hold, and skips suspended organizations', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await storeSecret(other, 'c');
    await h.sql(other.orgId, `update organization set status = 'suspended' where id = $1`, [other.orgId]);
    await rewrapSecrets(h.deps, { target_wrap_key_version: 9 }, live);
    await h.sql(other.orgId, `update organization set status = 'active' where id = $1`, [other.orgId]);
    await expect(rewrapSecrets(h.deps, { target_wrap_key_version: 9 }, live)).rejects.toMatchObject({ code: 'target_key_unavailable' });
    expect(await versions(other)).toMatchObject([{ wrap_key_version: 1 }]);
  });
});
