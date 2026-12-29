import { loadTenant } from '@waggle/ingest/testing/harness';
import { enqueueWorkerJob, withTenantTx } from '@waggle/db';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { WORKER_TASK_NAMES } from './index';
import { ensureScheduledJobs, nextDailyRun, scheduleKey } from './jobs';
import { listActiveOrgIds, listComplianceOrgIds } from './orgs';
import { runOnce } from './run-once';
import { createWorkerHarness, type WorkerHarness } from './testing/harness';

const demo = loadTenant('org_hive_demo');
const other = loadTenant('org_non_hive');
let h: WorkerHarness;

beforeAll(async () => {
  h = await createWorkerHarness(inject('templateDatabase'), [demo, other]);
});
afterAll(() => h.close());
afterEach(async () => {
  vi.restoreAllMocks();
  await h.sql(demo.orgId, 'delete from graphile_worker._private_jobs');
  await h.sql(other.orgId, `update organization set status = 'active' where id = $1`, [other.orgId]);
});

const rerun = (tenant = demo) =>
  withTenantTx(h.db, tenant.orgId, (trx) => enqueueWorkerJob(trx, { task: 'attribution.rerun', orgId: tenant.orgId, payload: { program_id: tenant.programId }, jobKey: `attribution:${tenant.programId}` }));
const pending = async (task: string) => (await h.jobs()).filter((job) => job.task === task);

describe('runOnce', () => {
  it('works off a job that web has queued, for either tenant, and leaves the daily ones for their date', async () => {
    for (const tenant of [demo, other]) await rerun(tenant);
    expect(await h.runOnce({ now: new Date() })).toEqual({ status: 'done', succeeded: 3, failed: 0 }); // two and edge.r2_replay
    for (const { orgId, programId } of [demo, other]) {
      const [program] = await h.sql(orgId, 'select active_attribution_run_id from program where id = $1', [programId]);
      expect(program?.active_attribution_run_id).toEqual(expect.any(String));
    }
    expect(await h.sql(demo.orgId, 'select code_sha, window_days, status from attribution_run')).toEqual([{ code_sha: 'abcdef0', window_days: 30, status: 'committed' }]);
    expect((await h.jobs()).map((job) => job.task).sort()).toEqual(['retention.purge', 'vault.rewrap']);
  });

  it('stands back while another run is active, and never waits for it', async () => {
    await rerun();
    let letGo = () => {};
    let started = () => {};
    const isStarted = new Promise<void>((resolve) => (started = resolve));
    const gate = new Promise<void>((resolve) => (letGo = resolve));
    const attribution = { computeRunCredits: () => [] };
    const replay = { ...h.deps.replay, listShards: async () => (started(), await gate, { shards: [], nextToken: null }) };
    const first = h.runOnce({ overrides: { replay, attribution } });
    await isStarted;
    try {
      expect(await h.runOnce()).toEqual({ status: 'skipped', succeeded: 0, failed: 0 });
    } finally {
      letGo();
    }
    expect(await first).toMatchObject({ status: 'done', succeeded: 2 });
    expect(await h.runOnce()).toMatchObject({ status: 'done' }); // the lock went with the run
  });

  it('stays within WORKER_POOL_MAX and closes every connection', async () => {
    const observer = new pg.Client({ connectionString: h.envSource.WORKER_DATABASE_URL });
    await observer.connect();
    const mine = async () =>
      (await observer.query<{ n: number }>(`select count(*)::int as n from pg_stat_activity where application_name = 'waggle-worker' and pid <> pg_backend_pid()`)).rows[0]!.n;
    try {
      const idle = await mine(); // the harness holds a pool of its own
      let peak = 0;
      const replay = { ...h.deps.replay, listShards: async () => ((peak = Math.max(peak, await mine())), { shards: [], nextToken: null }) };
      for (const tenant of [demo, other]) await rerun(tenant);
      await h.runOnce({ overrides: { replay } });
      expect(peak - idle).toBeGreaterThan(0);
      expect(peak - idle).toBeLessThanOrEqual(h.workerEnv.WORKER_POOL_MAX);
      await vi.waitFor(async () => expect(await mine()).toBeLessThanOrEqual(idle));
    } finally {
      await observer.end();
    }
  });

  it('frees the jobs of a run that was killed', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await rerun();
    await h.sql(demo.orgId, `update graphile_worker._private_jobs set locked_at = now(), locked_by = 'dead-worker', attempts = 1`);
    expect(await h.runOnce()).toMatchObject({ succeeded: 2, failed: 0 });
    expect(await pending('attribution.rerun')).toEqual([]);
  });

  it('stops at a safe point when its time is up', async () => {
    const replay = {
      ...h.deps.replay,
      listShards: () => new Promise<{ shards: []; nextToken: null }>((resolve) => setTimeout(() => resolve({ shards: [], nextToken: null }), 400)),
    };
    const result = await h.runOnce({ overrides: { replay }, budgetMs: 100 });
    expect(result.status).toBe('out_of_time');
  });

  it('records the class of a failure and nothing of its message', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await rerun();
    const attribution = { computeRunCredits: () => { throw new TypeError('someone@example.invalid'); } };
    expect(await h.runOnce({ overrides: { attribution } })).toMatchObject({ succeeded: 1, failed: 1 });
    const [job] = await pending('attribution.rerun');
    expect(job).toMatchObject({ attempts: 1, last_error: expect.stringContaining('TypeError') });
    expect(job?.last_error).not.toContain('someone');
    expect(JSON.stringify(error.mock.calls)).not.toContain('someone');
  });

  it('raises an alert when a job has used up its attempts', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await h.sql(demo.orgId, `select graphile_worker.add_job('cycle.seal', '{"org_id": "not-a-uuid"}'::json, max_attempts := 1)`);
    expect(await h.runOnce()).toMatchObject({ failed: 1 });
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/ALERT job_failed_permanently .*"task":"cycle.seal"/));
  });

  it('refuses any other database role', async () => {
    await expect(runOnce({ ...h.workerEnv, WORKER_DATABASE_URL: h.envSource.WORKER_DATABASE_URL!.replace(/\/\/[^@]*@/, `//${new URL(process.env.DATABASE_URL!).username}:${new URL(process.env.DATABASE_URL!).password}@`) }))
      .rejects.toThrow('app_worker');
  });
});

describe('the queue behind row level security', () => {
  it('lets app_worker in through the policy that the migrator created, and app_web nowhere', async () => {
    const tables = await h.sql<{ relname: string; policies: string[] | null; web: boolean }>(demo.orgId, `
      select c.relname, (select array_agg(p.polname::text) from pg_policy p where p.polrelid = c.oid) as policies,
        has_table_privilege('app_web', c.oid, 'select, insert, update, delete') as web
      from pg_class c where c.relnamespace = 'graphile_worker'::regnamespace and c.relkind = 'r' and c.relrowsecurity`);
    expect(tables.length).toBeGreaterThan(0);
    for (const table of tables) expect(table).toMatchObject({ policies: ['app_worker_all'], web: false });
    expect(await h.sql(demo.orgId, `select has_schema_privilege('app_web', 'graphile_worker', 'usage') as web`)).toEqual([{ web: false }]);
  });

  it('gives app_worker no way to change the schema or to leave row level security', async () => {
    expect(await h.sql(demo.orgId, `select rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, has_schema_privilege('app_worker', 'public', 'create') as can_create from pg_roles where rolname = 'app_worker'`))
      .toEqual([{ rolsuper: false, rolbypassrls: false, rolcreatedb: false, rolcreaterole: false, can_create: false }]);
    expect(await h.worker.selectFrom('organization').select('id').execute()).toEqual([]);
  });
});

describe('schedules', () => {
  it('names the next date, strictly in the future', () => {
    expect(nextDailyRun(new Date('2026-10-01T08:16:59Z')).toISOString()).toBe('2026-10-01T08:17:00.000Z');
    expect(nextDailyRun(new Date('2026-10-01T08:17:00Z')).toISOString()).toBe('2026-10-02T08:17:00.000Z');
    expect(nextDailyRun(new Date('2026-12-31T23:00:00Z')).toISOString()).toBe('2027-01-01T08:17:00.000Z');
  });

  it('keeps a date once it is set, and replaces a job that has given up', async () => {
    const first = new Date('2026-10-01T00:00:00Z');
    await ensureScheduledJobs(h.worker, first);
    await ensureScheduledJobs(h.worker, new Date('2026-10-02T12:00:00Z')); // the job of the 1st was missed, not moved
    const [job] = await pending('retention.purge');
    expect(job?.run_at.toISOString()).toBe('2026-10-01T08:17:00.000Z');
    await h.sql(demo.orgId, 'update graphile_worker._private_jobs set attempts = max_attempts');
    await ensureScheduledJobs(h.worker, new Date('2026-10-03T12:00:00Z'));
    expect((await h.jobs()).map((row) => [row.key, row.attempts])).toEqual([[scheduleKey('edge.r2_replay'), 0], [scheduleKey('retention.purge'), 0], [scheduleKey('vault.rewrap'), 0]]);
    expect((await pending('vault.rewrap'))[0]?.run_at.toISOString()).toBe('2026-10-04T08:17:00.000Z');
  });
});

describe('organization lists', () => {
  it('leave a suspended organization out of ordinary work and keep it for legal duties', async () => {
    await h.sql(other.orgId, `update organization set status = 'suspended' where id = $1`, [other.orgId]);
    expect(await listActiveOrgIds(h.worker)).toEqual([demo.orgId]);
    expect(await listComplianceOrgIds(h.worker)).toEqual([demo.orgId, other.orgId].sort());
  });
});

it('has a handler for every task name', async () => {
  const { createWorkerTasks } = await import('./tasks');
  expect(Object.keys(createWorkerTasks(h.deps, new AbortController().signal)).sort()).toEqual([...WORKER_TASK_NAMES].sort());
});
