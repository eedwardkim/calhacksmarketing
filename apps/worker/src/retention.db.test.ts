import { purgeOrganization } from '@waggle/governance';
import { ALL_CAPABILITIES, bind, loadTenant, mintRef, stage } from '@waggle/ingest/testing/harness';
import { sql } from 'kysely';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { purgeExpiredData } from './tasks/retention-purge';
import { createWorkerHarness, insertRow, type WorkerHarness } from './testing/harness';

const demo = loadTenant('org_hive_demo');
const other = loadTenant('org_non_hive');
const goal = demo.text('program_stage', 'key', 2);
const { orgId, programId, connectionId } = demo;
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);
const idFrom = (days: number) => uuidv7({ msecs: ago(days).getTime() });
let h: WorkerHarness;

beforeAll(async () => {
  h = await createWorkerHarness(inject('templateDatabase'), [demo, other]);
  await h.setManifest(demo, ALL_CAPABILITIES);
});
afterAll(() => h.close());
beforeEach(() => void vi.spyOn(console, 'warn').mockImplementation(() => undefined));
afterEach(async () => {
  vi.restoreAllMocks();
  for (const id of [orgId, other.orgId]) {
    await h.sql(id, 'update program set active_attribution_run_id = null, program_end_at = null');
    for (const table of [
      'attribution_run', 'metric_snapshot', 'external_object', 'insight', 'rollup_daily', 'cost_entry', 'message_hash_log', 'event', 'event_dedupe', 'touch', 'conversion',
      'series_cohort_membership', 'subject', 'contact_lead', 'rate_limit_bucket',
    ]) await h.sql(id, `delete from ${table}`);
    await h.sql(id, `update organization set status = 'active' where id = $1`, [id]);
  }
  await h.sql(orgId, 'delete from edge_unknown_ref_daily');
  await h.sql(orgId, 'delete from graphile_worker._private_jobs');
  for (const key of h.dlq.keys()) await h.dlq.remove(key);
});

const live = new AbortController().signal;
const purge = () => purgeExpiredData(h.deps, {}, live);
const ids = async (table: string, org = orgId) => (await h.sql<{ id: string }>(org, `select id from ${table} order by id`)).map((row) => row.id);
const add = async (table: string, row: Record<string, unknown>, org = orgId): Promise<string> => String((await insertRow(h, org, table, { org_id: org, id: uuidv7(), ...row })).id);

describe('linkedin_api data', () => {
  const object = (object_type: string, days: number, over: Record<string, unknown> = {}) =>
    add('external_object', { id: idFrom(days), connection_id: connectionId, object_type, external_id: uuidv7(), provenance: 'linkedin_api', ...over });
  const snapshot = (days: number, external_object_id: string | null, over: Record<string, unknown> = {}) =>
    add('metric_snapshot', {
      connection_id: connectionId, external_object_id, metric_key: 'impressions', metric_value: 1, window_start: ago(days), window_end: ago(days), observed_at: ago(days),
      provisional: false, provenance: 'linkedin_api', ...over,
    });

  it('expires after 56 days for profiles, 180 for posts and 365 for page reports, with every measurement', async () => {
    const kept: string[] = [];
    const keptSnapshots: string[] = [];
    for (const [type, limit] of [['organization', 56], ['post', 180], ['page_statistics', 365], ['something_new', 180]] as const) {
      const old = await object(type, limit + 1);
      await snapshot(1, old); // a fresh measurement of an expired object is a copy of it
      const fresh = await object(type, limit - 1);
      kept.push(fresh);
      keptSnapshots.push(await snapshot(limit - 1, fresh));
      await snapshot(limit + 1, fresh);
    }
    keptSnapshots.push(await snapshot(179, null));
    await snapshot(181, null);
    await purge();
    expect(await ids('external_object')).toEqual(kept.sort());
    expect(await ids('metric_snapshot')).toEqual(keptSnapshots.sort());
  });

  it('expires in every derived copy: insights, rollups, events and costs', async () => {
    const insight = (days: number, provenance = 'linkedin_api') => add('insight', { program_id: programId, kind: 'k', body_json: '{}', provenance, created_at: ago(days) });
    const rollup = (days: number, provenance = 'linkedin_api') => add('rollup_daily', { program_id: programId, day: ago(days).toISOString().slice(0, 10), click_origin: 'none', provenance });
    const event = (days: number, provenance = 'linkedin_api') =>
      add('event', { program_id: programId, occurred_at: ago(days), event_id: uuidv7(), event_type: 'daily_totals', schema_version: 1, payload_json: '{}', provenance });
    const cost = (days: number, over: Record<string, unknown> = {}) =>
      add('cost_entry', {
        program_id: programId, scope_kind: 'shared_overhead', drop_key: uuidv7(), period_start: '2026-01-01', period_end: '2026-01-31', entry_kind: 'actual', allocation_mode: 'additive',
        cash_cents: 1, labor_minutes: 0, currency: 'USD', provenance: 'linkedin_api', created_at: ago(days), ...over,
      });
    const kept: Record<string, string[]> = {};
    for (const [table, make] of [['insight', insight], ['rollup_daily', rollup], ['event', event]] as const) {
      await make(182);
      kept[table] = [await make(178), await make(300, 'client_supplied')];
    }
    const expired = await cost(182);
    kept.cost_entry = [await cost(300, { provenance: 'client_supplied', status: 'superseded', superseded_by_id: expired }), await cost(10)];
    await purge();
    for (const [table, expected] of Object.entries(kept)) expect([table, await ids(table)]).toEqual([table, expected.sort()]);
    expect(await h.sql(orgId, `select superseded_by_id from cost_entry where status = 'superseded'`)).toEqual([{ superseded_by_id: null }]);
  });

  it('goes at its own earlier date, but a later one does not extend the limit', async () => {
    await object('post', 10, { delete_by: ago(1) });
    await object('organization', 60, { delete_by: ago(-300) });
    const kept = await object('post', 400, { provenance: 'platform_reported' }); // no limit of its own
    await purge();
    expect(await ids('external_object')).toEqual([kept]);
  });
});

describe('limits of our own data', () => {
  it('message hashes go after 30 days', async () => {
    const hash = (occurredAt: Date) => add('message_hash_log', {
      connection_id: connectionId, program_id: programId, sg_message_id_hash: 'a'.repeat(64), hmac_key_version: 1, last_event_type: 'delivered',
      occurred_at: occurredAt, delete_by: new Date(occurredAt.getTime() + 30 * DAY),
    });
    await hash(ago(30.01));
    const kept = await hash(ago(29.9));
    await purge();
    expect(await ids('message_hash_log')).toEqual([kept]);
  });

  describe('event_dedupe', () => {
    const marker = (key: string, expiresAt: Date) =>
      insertRow(h, orgId, 'event_dedupe', { org_id: orgId, bucket_month: '2026-01-01', source_namespace: 'edge', dedupe_key: key, expires_at: expiresAt });
    const keys = async () => (await h.sql(orgId, 'select dedupe_key from event_dedupe order by 1')).map((row) => row.dedupe_key);

    it.each([
      ['no end', null, []],
      ['an end in the future', ago(-10), []],
      ['an end 59 days ago', ago(59), ['past']],
      ['an end 61 days ago', ago(61), []],
    ])('stays for its 13 months, and with %s for 60 days after the close', async (_, end, expectedPast) => {
      await h.sql(orgId, 'update program set program_end_at = $2 where id = $1', [programId, end]);
      await marker('past', ago(1));
      await marker('future', ago(-1));
      await purge();
      expect(await keys()).toEqual(['future', ...expectedPast]);
    });
  });

  it('contacts go with their withdrawal or 24 months after the last activity', async () => {
    const lead = (over: Record<string, unknown>) => add('contact_lead', { email_enc: Buffer.from('synthetic'), consent_at: ago(10), consent_channel: 'form', ...over });
    await lead({ opted_out_at: ago(0.01) });
    await lead({ unsubscribed_at: ago(0.01) });
    await lead({ consent_at: ago(800) });
    const kept = [await lead({}), await lead({ consent_at: ago(800), last_click_at: ago(100) })];
    await purge();
    expect(await ids('contact_lead')).toEqual(kept.sort());
  });

  it('counters and quarantined records go when they have expired', async () => {
    for (const [key, days] of [['old', 1], ['new', -1]] as const) await insertRow(h, orgId, 'rate_limit_bucket', { org_id: orgId, bucket_key: key, window_start: ago(2), count: 1, expires_at: ago(days) });
    for (const [host, days] of [['01', 430], ['02', 300]] as const) await insertRow(h, orgId, 'edge_unknown_ref_daily', { host_id: `01940000-0000-7000-8003-0000000000${host}`, day: ago(days), hit_count: 1 });
    for (const days of [32, 5]) h.dlq.put(`quarantine/${ago(days).toISOString().slice(0, 10).replaceAll('-', '/')}/${uuidv7()}_1.json`, '{}');
    await purge();
    expect(await h.sql(orgId, 'select bucket_key from rate_limit_bucket')).toEqual([{ bucket_key: 'new' }]);
    expect(await h.sql(orgId, 'select host_id from edge_unknown_ref_daily')).toEqual([{ host_id: '01940000-0000-7000-8003-000000000002' }]);
    expect(h.dlq.keys()).toEqual([expect.stringContaining(ago(5).toISOString().slice(0, 10).replaceAll('-', '/'))]);
  });

  it('people stay linked for 24 months after the end of the last program they took part in', async () => {
    const [second] = await h.sql<{ id: string }>(orgId, 'select id from program where id <> $1', [programId]);
    expect(await h.reasons(demo, [bind(1, mintRef(h.env, demo)), stage(1, goal), bind(2, mintRef(h.env, demo)), stage(2, goal)])).toEqual(['ok', 'ok', 'ok', 'ok']);
    const people = await h.sql<{ id: string; ledger_hash: string }>(orgId, 'select id, ledger_hash from subject order by external_subject_id');
    await insertRow(h, orgId, 'touch', {
      org_id: orgId, id: uuidv7(), program_id: second!.id, subject_id: people[1]!.id, touch_type: 'utm_only', touch_class: 'click', click_origin: 'none', carried_by: 'url',
      ref_integrity: 'utm_only', registry_status: 'unverified', is_nurture: false, arrived_at: ago(1), bound_at: ago(1),
    });
    await insertRow(h, orgId, 'series_cohort_membership', { org_id: orgId, id: uuidv7(), series_key: 's', cohort_key: 'c', program_id: programId, is_returning: false, ledger_hash: people[0]!.ledger_hash });
    const end = (months: number) => h.sql(orgId, `update program set program_end_at = now() - make_interval(months => $2) where id = $1`, [programId, months]);
    await end(23);
    await purge();
    expect(await ids('subject')).toHaveLength(2);
    expect(await ids('conversion')).toHaveLength(2);

    await end(25);
    await purge();
    expect(await ids('subject')).toEqual([people[1]!.id]); // still active in the other program
    expect(await ids('conversion')).toEqual([]);
    expect(await h.sql(orgId, 'select program_id from touch')).toEqual([{ program_id: second!.id }]);
    expect(await h.sql(orgId, 'select ledger_hash from series_cohort_membership')).toEqual([{ ledger_hash: null }]);
    expect(await h.sql(orgId, 'select payload_json from event where subject_id = $1', [people[0]!.id])).toEqual([]);
  });
});

describe('attribution runs (ruling C-2)', () => {
  const run = (status: string, days: number, over: Record<string, unknown> = {}, org = demo) =>
    add('attribution_run', {
      program_id: org.programId, model_version: 'm', code_sha: 'c', window_days: 30, ingestion_watermark: ago(days), status, started_at: ago(days),
      committed_at: status === 'running' || status === 'failed' ? null : ago(days), ...over,
    }, org.orgId);

  it('deletes superseded and failed runs after 30 days with their credits, and no other', async () => {
    await h.reasons(demo, [bind(1, mintRef(h.env, demo)), stage(1, goal)]);
    const [conversion] = await ids('conversion');
    const credit = (run_id: string) => insertRow(h, orgId, 'attribution_credit', {
      org_id: orgId, run_id, id: uuidv7(), program_id: programId, conversion_id: conversion, view: 'first_touch', credit_kind: 'unattributed', credit_micros: 1_000_000,
    });
    const doomed = [await run('superseded', 31), await run('superseded', 90), await run('failed', 31)];
    const active = await run('superseded', 400); // the reference protects it, whatever its status
    await h.sql(orgId, 'update program set active_attribution_run_id = $2 where id = $1', [programId, active]);
    const kept = [active, await run('superseded', 29), await run('failed', 29), await run('committed', 400), await run('running', 400), await run('superseded', 5, { started_at: ago(60) })];
    for (const id of [...doomed, ...kept]) await credit(id);
    await purge();
    expect(await ids('attribution_run')).toEqual(kept.sort());
    expect((await h.sql<{ run_id: string }>(orgId, 'select run_id from attribution_credit order by run_id')).map((row) => row.run_id)).toEqual(kept);
  });

  it('sweeps suspended organizations as well', async () => {
    await run('superseded', 31, {}, other);
    await h.sql(other.orgId, `update organization set status = 'suspended' where id = $1`, [other.orgId]);
    await purge();
    expect(await ids('attribution_run', other.orgId)).toEqual([]);
  });

  it('works in statements of at most 50 runs, each its own transaction, under a 60 second limit', async () => {
    await h.sql(orgId, `
      insert into attribution_run (org_id, id, program_id, model_version, code_sha, window_days, ingestion_watermark, status, started_at, committed_at)
      select $1, gen_random_uuid(), $2, 'm', 'c', 30, now() - interval '40 days', 'superseded', now() - interval '40 days', now() - interval '40 days' from generate_series(1, 120)`, [orgId, programId]);
    expect((await sql<{ statement_timeout: string }>`show statement_timeout`.execute(h.worker)).rows).toEqual([{ statement_timeout: '1min' }]);
    const sizes: number[] = [];
    const db = h.worker.withPlugin({
      transformQuery: ({ node }) => node,
      transformResult: async ({ result }) => (sizes.push(Number(result.numAffectedRows ?? 0n)), result),
    });
    expect(await purgeOrganization(db, orgId)).toEqual({ counts: { attribution_run: 120 }, complete: true });
    expect(sizes.filter((size) => size > 0)).toEqual([50, 50, 20]);
  });
});

describe('the run itself', () => {
  it('raises an alert for rows outside every monthly partition, also of an unknown organization', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await purge();
    expect(error).not.toHaveBeenCalled();
    const stray = { program_id: null, occurred_at: '2031-01-01T00:00:00Z', event_id: 'x', event_type: 'arrival', schema_version: 1, payload_json: '{}', provenance: 'first_party' };
    const bogus = '01940000-0000-7000-8000-0000000000dd';
    await add('event', stray, bogus);
    try {
      await purge();
      expect(error).toHaveBeenCalledWith(expect.stringMatching(/ALERT default_partition_not_empty .*"event_default":1,"event_dedupe_default":0/));
    } finally {
      await h.sql(bogus, 'delete from event');
    }
  });

  it('issues no DDL', async () => {
    const statements: string[] = [];
    const { createAppWorkerPool, createDb } = await import('@waggle/db');
    const pool = createAppWorkerPool({ connectionString: h.envSource.WORKER_DATABASE_URL!, max: 1 });
    pool.on('connect', (client) => {
      const query = client.query.bind(client) as (...args: unknown[]) => unknown;
      client.query = ((...args: unknown[]) => {
        const [first] = args;
        statements.push(typeof first === 'string' ? first : String((first as { text?: string }).text));
        return query(...args);
      }) as typeof client.query;
    });
    const db = createDb(pool);
    try {
      await purgeExpiredData({ ...h.deps, db }, {}, live);
    } finally {
      await db.destroy();
    }
    expect(statements.length).toBeGreaterThan(30);
    for (const statement of statements) expect(statement.trim()).toMatch(/^(?:begin|commit|start transaction|select|delete|update|insert)\b/i);
  });

  it('continues in the next run when its time is up', async () => {
    const stopped = new AbortController();
    stopped.abort();
    await purgeExpiredData(h.deps, {}, stopped.signal);
    const [job] = await h.jobs();
    expect(job).toMatchObject({ task: 'retention.purge', key: 'schedule:retention.purge' });
    expect(job!.run_at.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
  });

  it('goes on with the other organizations when one fails, and then reports it', async () => {
    await insertRow(h, other.orgId, 'rate_limit_bucket', { org_id: other.orgId, bucket_key: 'old', window_start: ago(2), count: 1, expires_at: ago(1) });
    const real = h.worker.transaction.bind(h.worker);
    let calls = 0;
    const db = new Proxy(h.worker, {
      get(target, name) {
        if (name === 'transaction') return () => ((calls += 1) === 1 ? { execute: () => Promise.reject(Object.assign(new Error('x'), { code: '57014' })) } : real());
        const value = Reflect.get(target, name) as unknown;
        return typeof value === 'function' ? (value.bind(target) as unknown) : value;
      },
    });
    await expect(purgeExpiredData({ ...h.deps, db }, {}, live)).rejects.toMatchObject({ code: 'pg_57014' });
    expect(await h.sql(other.orgId, 'select 1 from rate_limit_bucket')).toEqual([]);
  });
});
