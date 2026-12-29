import { EnvValidationError, parseWebEnv } from '@waggle/contracts/env';
import { assertRuntimeRole, createAppWebPool, createAppWorkerPool, createDb, type Database, enqueueWorkerJob, withTenantTx } from '@waggle/db';
import { type Kysely, sql } from 'kysely';
import pg from 'pg';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { idOf, tenants } from './lib/fixtures';
import { environmentNames, forbiddenWebVariables, webEnvironment } from './lib/web-server';

let web: Kysely<Database>;
let worker: Kysely<Database>;
let migrator: pg.Client;
beforeAll(async () => {
  const urls = inject('skeleton');
  web = createDb(createAppWebPool({ connectionString: urls.appWebUrl, max: 1 }));
  worker = createDb(createAppWorkerPool({ connectionString: urls.appWorkerUrl, max: 1 }));
  migrator = new pg.Client({ connectionString: urls.migratorUrl });
  await migrator.connect();
});
afterAll(() => Promise.all([web?.destroy(), worker?.destroy(), migrator?.end()]));

const { hive, nonHive } = tenants;
const code = async (promise: Promise<unknown>) => promise.then(() => 'ok', (error: { code?: string }) => error.code ?? 'no code');

describe('WS-7: database roles and isolation', () => {
  it('connects each runtime with its own NOBYPASSRLS role', async () => {
    await assertRuntimeRole(web, 'app_web');
    await assertRuntimeRole(worker, 'app_worker');
    const { rows } = await migrator.query(`select rolname, rolsuper, rolbypassrls, rolcanlogin from pg_roles where rolname = any($1) order by rolname`, [['migrator', 'app_web', 'app_worker', 'waggle_resolver']]);
    expect(rows).toEqual([
      { rolname: 'app_web', rolsuper: false, rolbypassrls: false, rolcanlogin: true },
      { rolname: 'app_worker', rolsuper: false, rolbypassrls: false, rolcanlogin: true },
      { rolname: 'migrator', rolsuper: false, rolbypassrls: false, rolcanlogin: true },
      { rolname: 'waggle_resolver', rolsuper: false, rolbypassrls: true, rolcanlogin: false },
    ]);
  });

  it('shows nothing without a tenant context, even to the table owner', async () => {
    for (const table of ['organization', 'program', 'subject', 'event', 'event_default', 'event_dedupe_default', 'short_binding'] as const) {
      expect(await web.selectFrom(table).selectAll().execute()).toEqual([]);
      expect(await worker.selectFrom(table).selectAll().execute()).toEqual([]);
    }
    expect((await migrator.query('select id from organization')).rows).toEqual([]);
    for (const tenant of [hive, nonHive]) {
      expect(await withTenantTx(worker, tenant.org_id, (trx) => trx.selectFrom('organization').select('id').execute())).toEqual([{ id: tenant.org_id }]);
    }
  });

  it('resolves across tenants only through the eight resolver functions', async () => {
    const count = async (db: Kysely<Database>, query: ReturnType<typeof sql>) => (await query.execute(db)).rows.length;
    const hostId = idOf(hive, 'host');
    expect(await count(web, sql`select * from list_edge_host_bindings('hive-demo.example.invalid')`)).toBe(1);
    expect(await count(web, sql`select * from resolve_short_binding(${hostId}, '7K3QXMT')`)).toBe(1);
    expect(await count(web, sql`select * from resolve_connection_for_webhook(${idOf(nonHive, 'connection')})`)).toBe(1);
    expect(await count(web, sql`select * from list_user_memberships(${idOf(hive, 'auth.user')})`)).toBe(1);
    const keyHash = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex');
    await withTenantTx(web, nonHive.org_id, (trx) => trx.insertInto('api_key').values({
      org_id: nonHive.org_id, id: uuidv7(), connector_id: idOf(nonHive, 'connection'), key_prefix: 'skeleton', key_hash: keyHash, scope: 'ingest', last_four: 'zzzz',
    }).execute());
    expect((await sql`select org_id from resolve_api_key('skeleton', ${keyHash})`.execute(web)).rows).toEqual([{ org_id: nonHive.org_id }]);
    expect(await count(web, sql`select * from resolve_api_key('skeleton', ${'0'.repeat(64)})`)).toBe(0);
    expect(await count(worker, sql`select list_active_org_ids()`)).toBe(3);
    expect(await count(worker, sql`select list_compliance_org_ids()`)).toBe(3);
    expect(await count(worker, sql`select * from count_default_partition_rows()`)).toBe(1);
  });

  it('gives waggle_resolver no write privilege, and runtime roles no way to become it', async () => {
    const { rows } = await migrator.query(`
      select count(*)::int as writable from pg_class c
      where c.relkind in ('r', 'p') and c.relnamespace in ('public'::regnamespace, 'auth'::regnamespace, 'graphile_worker'::regnamespace)
        and has_table_privilege('waggle_resolver', c.oid, 'insert,update,delete,truncate')`);
    expect(rows).toEqual([{ writable: 0 }]);
    expect(await code(sql`set role waggle_resolver`.execute(web))).toBe('42501');
    expect(await code(sql`set role waggle_resolver`.execute(worker))).toBe('42501');
  });

  it('enqueues allowlisted jobs for the active tenant only', async () => {
    const enqueue = (contextOrg: string, payloadOrg: string, task: string) => withTenantTx(web, contextOrg, (trx) => enqueueWorkerJob(trx, { task: task as 'cycle.seal', orgId: payloadOrg }));
    expect(await enqueue(hive.org_id, hive.org_id, 'cycle.seal')).toEqual(expect.any(Number));
    expect(await code(enqueue(hive.org_id, nonHive.org_id, 'cycle.seal'))).toBe('42501');
    expect(await code(enqueue(hive.org_id, hive.org_id, 'retention.purge'))).toBe('42501');
    expect(await code(sql`select 1 from graphile_worker.jobs`.execute(web))).toBe('42501');
  });

  it('lets app_web use the auth schema and keeps app_worker out', async () => {
    expect(await web.selectFrom('auth.user').select('emailVerified').where('id', '=', idOf(hive, 'auth.user')).execute()).toEqual([{ emailVerified: true }]);
    expect(await code(worker.selectFrom('auth.user').select('id').execute())).toBe('42501');
    expect(await code(sql`alter table auth."user" add column x int`.execute(web))).toBe('42501');
  });
});

describe('WS-7: secrets in the web process', () => {
  it('starts the web server without worker secrets or privileged database credentials', () => {
    const names = environmentNames(inject('skeleton').webPid);
    expect(names).toContain('DATABASE_URL');
    expect(names.filter((name) => forbiddenWebVariables.includes(name))).toEqual([]);
  });

  it('refuses a web environment that contains a worker secret, without echoing it', () => {
    const canary = `canary-${crypto.randomUUID()}`;
    const env = webEnvironment({ DATABASE_URL: inject('skeleton').appWebUrl });
    expect(() => parseWebEnv(env)).not.toThrow();
    let failure: unknown;
    try {
      parseWebEnv({ ...env, VAULT_WRAP_PRIVATE_KEYS_JSON: canary });
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(EnvValidationError);
    expect(String((failure as Error).message)).toContain('VAULT_WRAP_PRIVATE_KEYS_JSON');
    expect(JSON.stringify(failure) + String((failure as Error).stack)).not.toContain(canary);
  });
});
