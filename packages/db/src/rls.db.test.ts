import { runOnce } from 'graphile-worker';
import { type Kysely, sql } from 'kysely';
import pg from 'pg';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { Database } from './database';
import { enqueueWorkerJob } from './jobs';
import { createAppWebPool, createAppWorkerPool, createDb } from './pools';
import { assertRuntimeRole, withTenantTx } from './tenant';
import { createScratchDatabase, type ScratchDatabase } from './testing/scratch';
import { inTenant, pgFailure, seedSharedHost, seedTenant, type SeededTenant } from './testing/seed';

let scratch: ScratchDatabase;
let migrator: pg.Client;
let webPool: pg.Pool;
let workerPool: pg.Pool;
let web: Kysely<Database>;
let worker: Kysely<Database>;
let a: SeededTenant;
let b: SeededTenant;
let sharedHostId: string;
let hostA: string;

beforeAll(async () => {
  scratch = await createScratchDatabase(inject('templateDatabase'));
  migrator = new pg.Client({ connectionString: scratch.migratorUrl });
  await migrator.connect();
  a = await seedTenant(migrator, 'tenant-a', '7K3QXMT');
  b = await seedTenant(migrator, 'tenant-b', '7K3QXMT'); // the same ref_code is legal in another tenant
  sharedHostId = await seedSharedHost(migrator, 'go.example.invalid');
  hostA = uuidv7();
  await inTenant(migrator, a.orgId, async () => {
    await migrator.query(`insert into host (id, org_id, hostname, is_shared, status) values ($1, $2, 'a.example.invalid', false, 'active')`, [hostA, a.orgId]);
    await migrator.query(`insert into membership (org_id, user_id, role) values ($1, $2, 'owner')`, [a.orgId, a.userId]);
  });
  // max 1 so every test reuses one connection: leaked tenant context would show up immediately.
  webPool = createAppWebPool({ connectionString: scratch.appWebUrl, max: 1 });
  workerPool = createAppWorkerPool({ connectionString: scratch.appWorkerUrl, max: 1 });
  web = createDb(webPool);
  worker = createDb(workerPool);
});
afterAll(async () => {
  await Promise.all([web?.destroy(), worker?.destroy(), migrator?.end()]);
  await scratch?.drop();
});

describe('withTenantTx', () => {
  it('sees only the active tenant', async () => {
    for (const tenant of [a, b]) {
      const orgs = await withTenantTx(web, tenant.orgId, (trx) => trx.selectFrom('organization').select('id').execute());
      expect(orgs).toEqual([{ id: tenant.orgId }]);
      const programs = await withTenantTx(web, tenant.orgId, (trx) => trx.selectFrom('program').select('org_id').execute());
      expect(programs).toEqual([{ org_id: tenant.orgId }]);
    }
  });

  it('leaves no tenant context on the pooled connection after commit or rollback', async () => {
    await withTenantTx(web, a.orgId, async () => undefined);
    expect(await web.selectFrom('program').selectAll().execute()).toEqual([]);
    await expect(withTenantTx(web, a.orgId, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(await web.selectFrom('program').selectAll().execute()).toEqual([]);
    expect(webPool.idleCount).toBe(1);
  });

  it('rolls back work when the callback throws', async () => {
    await expect(withTenantTx(web, a.orgId, async (trx) => {
      await trx.insertInto('campaign').values({ org_id: a.orgId, id: uuidv7(), program_id: a.programId, key: 'k', name: 'n', starts_at: new Date(), ends_at: new Date() }).execute();
      throw new Error('boom');
    })).rejects.toThrow('boom');
    expect(await withTenantTx(web, a.orgId, (trx) => trx.selectFrom('campaign').selectAll().execute())).toEqual([]);
  });

  it('rejects anything that is not a UUID before opening a transaction', async () => {
    await expect(withTenantTx(web, `${a.orgId}' or true --`, async () => 1)).rejects.toThrow(TypeError);
  });

  it('refuses privileged or unexpected credentials', async () => {
    await expect(assertRuntimeRole(web, 'app_web')).resolves.toBeUndefined();
    await expect(assertRuntimeRole(worker, 'app_web')).rejects.toThrow(/unprivileged app_web role/);
  });
});

describe('cross-tenant writes', () => {
  it('cannot insert, update or delete another tenant row', async () => {
    const insert = withTenantTx(web, a.orgId, (trx) =>
      trx.insertInto('source_bucket').values({ org_id: b.orgId, id: uuidv7(), program_id: b.programId, key: 'x', name: 'x', channel_group: 'x' }).execute());
    expect((await pgFailure(insert)).code).toBe('42501');
    const touched = await withTenantTx(web, a.orgId, async (trx) => [
      await trx.updateTable('program').set({ name: 'taken over' }).where('id', '=', b.programId).executeTakeFirst(),
      await trx.deleteFrom('source_bucket').where('org_id', '=', b.orgId).executeTakeFirst(),
    ]);
    expect(touched).toMatchObject([{ numUpdatedRows: 0n }, { numDeletedRows: 0n }]);
  });

  it('cannot reference another tenant through a composite foreign key', async () => {
    const stolen = withTenantTx(web, a.orgId, (trx) =>
      trx.insertInto('campaign').values({ org_id: a.orgId, id: uuidv7(), program_id: b.programId, key: 'k', name: 'n', starts_at: new Date(), ends_at: new Date() }).execute());
    expect((await pgFailure(stolen)).code).toBe('23503');
  });
});

describe('host policies', () => {
  const visible = (orgId: string) => withTenantTx(web, orgId, (trx) => trx.selectFrom('host').select('hostname').orderBy('hostname').execute());

  it('shows shared hosts to everyone and dedicated hosts to their owner only', async () => {
    expect(await visible(a.orgId)).toEqual([{ hostname: 'a.example.invalid' }, { hostname: 'go.example.invalid' }]);
    expect(await visible(b.orgId)).toEqual([{ hostname: 'go.example.invalid' }]);
  });

  it('does not let a tenant create, change or delete a shared host', async () => {
    const create = withTenantTx(web, a.orgId, (trx) => trx.insertInto('host').values({ id: uuidv7(), org_id: null, hostname: 'evil.example.invalid', is_shared: true }).execute());
    expect((await pgFailure(create)).code).toBe('42501');
    const results = await withTenantTx(web, a.orgId, async (trx) => [
      await trx.updateTable('host').set({ status: 'retired' }).where('id', '=', sharedHostId).executeTakeFirst(),
      await trx.deleteFrom('host').where('id', '=', sharedHostId).executeTakeFirst(),
    ]);
    expect(results).toMatchObject([{ numUpdatedRows: 0n }, { numDeletedRows: 0n }]);
  });

  it('does not let migrator read tenant hosts without a tenant context', async () => {
    const { rows } = await migrator.query('select hostname from host');
    expect(rows).toEqual([{ hostname: 'go.example.invalid' }]);
  });
});

describe('event partitions', () => {
  const insertEvent = (client: pg.Client, orgId: string, occurredAt: string) =>
    client.query(`insert into event (org_id, occurred_at, id, event_id, event_type, schema_version, payload_json, provenance)
      values ($1, $2, $3, 'evt', 'arrival', 1, '{}', 'origin_measured')`, [orgId, occurredAt, uuidv7()]);

  it('keeps direct reads of the default partition tenant-scoped, and lets migrator drain it', async () => {
    const bogusOrg = uuidv7();
    for (const orgId of [a.orgId, b.orgId, bogusOrg]) await inTenant(migrator, orgId, () => insertEvent(migrator, orgId, '2031-05-17T00:00:00Z'));

    const read = (orgId: string) => withTenantTx(web, orgId, (trx) => trx.selectFrom('event_default').select('org_id').execute());
    expect(await read(a.orgId)).toEqual([{ org_id: a.orgId }]);
    expect(await web.selectFrom('event_default').selectAll().execute()).toEqual([]);

    // The count sees every row, including the organization that does not exist.
    const { rows: counts } = await sql`select * from count_default_partition_rows()`.execute(worker);
    expect(counts).toEqual([{ event_default_count: 3, event_dedupe_default_count: 0 }]);

    // Documented recovery (V3 §5.4): move rows into a new month under each row's own tenant context.
    await inTenant(migrator, null, async () => {
      await migrator.query('create temp table drained on commit drop as select * from event_default');
      await migrator.query('delete from event_default');
      await migrator.query(`create table event_2031_05 partition of event for values from ('2031-05-01 00:00:00+00') to ('2031-06-01 00:00:00+00')`);
      const { rows } = await migrator.query<{ org_id: string }>('select distinct org_id from drained');
      for (const { org_id } of rows) {
        await migrator.query(`select set_config('app.org_id', $1, true)`, [org_id]);
        await migrator.query('insert into event select * from drained where org_id = $1', [org_id]);
      }
    });
    expect((await sql`select * from count_default_partition_rows()`.execute(worker)).rows).toEqual([{ event_default_count: 0, event_dedupe_default_count: 0 }]);
    expect(await withTenantTx(web, a.orgId, (trx) => trx.selectFrom('event').select('org_id').execute())).toEqual([{ org_id: a.orgId }]);
  });

  it('routes events by UTC month even when the session time zone differs', async () => {
    await inTenant(migrator, a.orgId, async () => {
      await migrator.query(`set local time zone 'America/Los_Angeles'`);
      await insertEvent(migrator, a.orgId, '2026-03-01T00:00:00Z');
    });
    const { rows } = await inTenant(migrator, a.orgId, () => migrator.query(`select tableoid::regclass::text as part from event where occurred_at = '2026-03-01T00:00:00Z'`));
    expect(rows).toEqual([{ part: 'event_2026_03' }]);
  });
});

describe('resolvers', () => {
  const keyHash = 'a'.repeat(64);

  beforeAll(async () => {
    await inTenant(migrator, a.orgId, async () => {
      await migrator.query(`insert into short_binding (id, host_id, code, code_kind, org_id, placement_ref_id, schedule_json) values ($1, $2, '7K3QXMT', 'canonical', $3, $4, '{}')`, [uuidv7(), sharedHostId, a.orgId, a.placementId]);
      await migrator.query(`insert into api_key (org_id, id, connector_id, key_prefix, key_hash, scope, last_four) values ($1, $2, $3, 'abcd1234', $4, 'ingest', 'zzzz')`, [a.orgId, uuidv7(), a.connectionId, keyHash]);
    });
  });

  it('return the expected rows with no tenant context at all', async () => {
    const one = async (db: Kysely<Database>, query: ReturnType<typeof sql>) => (await query.execute(db)).rows;
    expect(await one(web, sql`select org_id, program_id, placement_ref_id, status, ref_code, is_nurture, version from resolve_short_binding(${sharedHostId}, '7K3QXMT')`))
      .toEqual([{ org_id: a.orgId, program_id: a.programId, placement_ref_id: a.placementId, status: 'active', ref_code: '7K3QXMT', is_nurture: false, version: 1 }]);
    expect(await one(web, sql`select org_id, scope, connector_id, key_hash from resolve_api_key('abcd1234', ${keyHash})`))
      .toEqual([{ org_id: a.orgId, scope: 'ingest', connector_id: a.connectionId, key_hash: keyHash }]);
    expect(await one(web, sql`select * from resolve_api_key('abcd1234', ${'b'.repeat(64)})`)).toEqual([]);
    expect(await one(web, sql`select * from list_user_memberships(${a.userId})`))
      .toEqual([{ org_id: a.orgId, org_slug: 'tenant-a', role: 'owner', can_export_contacts: false }]);
    expect(await one(web, sql`select org_id, connector_type, status from resolve_connection_for_webhook(${b.connectionId})`))
      .toEqual([{ org_id: b.orgId, connector_type: 'webhook-generic', status: 'active' }]);
    expect(await one(web, sql`select * from list_edge_host_bindings('GO.example.invalid')`))
      .toEqual([{ host_id: sharedHostId, org_id: null, status: 'active' }]);
    expect(await one(worker, sql`select list_active_org_ids() as id`)).toEqual([a.orgId, b.orgId].sort().map((id) => ({ id })));
    expect(await one(worker, sql`select list_compliance_org_ids() as id`)).toEqual([a.orgId, b.orgId].sort().map((id) => ({ id })));
  });

  it('stop resolving a suspended organization, except for statutory work', async () => {
    const edgeHost = async (hostname: string) => (await sql`select * from list_edge_host_bindings(${hostname})`.execute(web)).rows;
    const dedicated = { host_id: hostA, org_id: a.orgId, status: 'active' };
    expect(await edgeHost('A.example.invalid')).toEqual([dedicated]);
    const setStatus = (status: string) => inTenant(migrator, a.orgId, () => migrator.query('update organization set status = $1 where id = $2', [status, a.orgId]));
    await setStatus('suspended');
    try {
      expect((await sql`select * from resolve_short_binding(${sharedHostId}, '7K3QXMT')`.execute(web)).rows).toEqual([]);
      expect((await sql`select * from resolve_api_key('abcd1234', ${keyHash})`.execute(web)).rows).toEqual([]);
      expect(await edgeHost('a.example.invalid')).toEqual([]);
      expect(await edgeHost('go.example.invalid')).toEqual([{ host_id: sharedHostId, org_id: null, status: 'active' }]);
      expect((await sql`select list_active_org_ids() as id`.execute(worker)).rows).toEqual([{ id: b.orgId }]);
      expect((await sql`select list_compliance_org_ids() as id`.execute(worker)).rows).toEqual([a.orgId, b.orgId].sort().map((id) => ({ id })));
    } finally {
      await setStatus('active');
    }
    expect(await edgeHost('a.example.invalid')).toEqual([dedicated]);
  });

  it('are split between app_web and app_worker', async () => {
    expect((await pgFailure(sql`select list_active_org_ids()`.execute(web))).code).toBe('42501');
    expect((await pgFailure(sql`select list_compliance_org_ids()`.execute(web))).code).toBe('42501');
    expect((await pgFailure(sql`select count_default_partition_rows()`.execute(web))).code).toBe('42501');
    expect((await pgFailure(sql`select * from resolve_api_key('abcd1234', 'x')`.execute(worker))).code).toBe('42501');
  });

  it('cannot be reached by logging in as, or switching to, waggle_resolver', async () => {
    const url = new URL(scratch.appWebUrl);
    url.username = 'waggle_resolver';
    const login = new pg.Client({ connectionString: url.toString() });
    expect((await pgFailure(login.connect())).code).toMatch(/^28/);
    expect((await pgFailure(sql`set role waggle_resolver`.execute(web))).code).toBe('42501');
  });
});

describe('enqueue_worker_job', () => {
  const enqueue = (orgId: string | null, task: string, payload: unknown, mode = 'replace', jobKey: string | null = null) =>
    web.transaction().execute(async (trx) => {
      if (orgId) await sql`select set_config('app.org_id', ${orgId}, true)`.execute(trx);
      return (await sql<{ id: number }>`select enqueue_worker_job(${task}, ${JSON.stringify(payload)}::jsonb, now(), ${jobKey}, ${mode}) as id`.execute(trx)).rows[0]?.id;
    });

  it.each(['erasure.process', 'connector.test_connection', 'connector.sync', 'attribution.rerun', 'cycle.seal'])('accepts %s', async (task) => {
    expect(await enqueue(a.orgId, task, { org_id: a.orgId })).toEqual(expect.any(Number));
  });

  it.each(['edge.r2_replay', 'erasure.replay', 'retention.purge', 'vault.rewrap', 'anything.else', ''])('rejects task %j', async (task) => {
    expect((await pgFailure(enqueue(a.orgId, task, { org_id: a.orgId }))).code).toBe('42501');
  });

  it('rejects a foreign, missing, malformed or absent tenant', async () => {
    const attempts: [string | null, unknown][] = [
      [a.orgId, { org_id: b.orgId }], [a.orgId, {}], [a.orgId, { org_id: null }], [a.orgId, { org_id: 'not-a-uuid' }],
      [a.orgId, { org_id: [a.orgId] }], [a.orgId, [a.orgId]], [a.orgId, 'text'], [null, { org_id: a.orgId }], [null, {}], [null, { org_id: null }],
      ['not-a-uuid', { org_id: a.orgId }], ['not-a-uuid', { org_id: 'not-a-uuid' }], // a malformed context is a denial, not a cast error
    ];
    for (const [org, payload] of attempts) expect((await pgFailure(enqueue(org, 'cycle.seal', payload))).code).toBe('42501');
  });

  it('rejects an unknown job_key_mode', async () => {
    expect((await pgFailure(enqueue(a.orgId, 'cycle.seal', { org_id: a.orgId }, 'other'))).code).toBe('22023');
  });

  it('accepts only job keys that carry the tenant prefix and a real suffix', async () => {
    const withKey = async (jobKey: string) => (await pgFailure(enqueue(a.orgId, 'cycle.seal', { org_id: a.orgId }, 'replace', jobKey))).code;
    const prefix = `${a.orgId}:`;
    for (const jobKey of ['', 'seal', ':seal', a.orgId, `${a.orgId}seal`, ` ${prefix}seal`, `${b.orgId}:seal`, `${a.orgId.toUpperCase()}:seal`]) {
      expect(await withKey(jobKey), JSON.stringify(jobKey)).toBe('42501');
    }
    for (const suffix of ['', '   ', '\t', ' \n\r\f\v', 'x'.repeat(476)]) expect(await withKey(prefix + suffix), JSON.stringify(suffix)).toBe('22023');
    for (const suffix of ['seal', 'v', ' seal', 'x'.repeat(475)]) expect(await withKey(prefix + suffix), JSON.stringify(suffix)).toBeUndefined();
  });

  it('does not let raw SQL replace or suppress the pending job of another tenant', async () => {
    const pending = () => sql<{ task: string; org: string }>`
      select t.identifier as task, j.payload ->> 'org_id' as org from graphile_worker._private_jobs j
      join graphile_worker._private_tasks t on t.id = j.task_id where j.key = ${`${b.orgId}:erase`}`.execute(worker);
    await withTenantTx(web, b.orgId, (trx) => enqueueWorkerJob(trx, { task: 'erasure.process', orgId: b.orgId, jobKey: 'erase' }));
    for (const mode of ['replace', 'preserve_run_at', 'unsafe_dedupe']) {
      expect((await pgFailure(enqueue(a.orgId, 'cycle.seal', { org_id: a.orgId }, mode, `${b.orgId}:erase`))).code).toBe('42501');
    }
    expect((await pending()).rows).toEqual([{ task: 'erasure.process', org: b.orgId }]);
  });

  it('gives app_web no direct route into graphile_worker', async () => {
    expect((await pgFailure(sql`select graphile_worker.add_job('retention.purge', '{}')`.execute(web))).code).toBe('42501');
    expect((await pgFailure(sql`select * from graphile_worker.jobs`.execute(web))).code).toBe('42501');
  });

  it('keeps equal job keys of two tenants apart, and app_worker can run the jobs', async () => {
    await sql`delete from graphile_worker._private_jobs`.execute(worker);
    for (const tenant of [a, b]) {
      for (let i = 0; i < 2; i += 1) {
        await withTenantTx(web, tenant.orgId, (trx) => enqueueWorkerJob(trx, { task: 'attribution.rerun', orgId: tenant.orgId, jobKey: 'rerun' }));
      }
    }
    const seen: unknown[] = [];
    await runOnce({
      pgPool: workerPool, noHandleSignals: true, concurrency: 1, logger: silentLogger,
      taskList: { 'attribution.rerun': (payload) => void seen.push(payload) },
    });
    expect(seen).toHaveLength(2);
    expect(seen).toEqual(expect.arrayContaining([{ org_id: a.orgId }, { org_id: b.orgId }]));
  });
});

const { Logger } = await import('graphile-worker');
const silentLogger = new Logger(() => () => undefined);
