import { ALL_CAPABILITIES, bind, forget, type GoldenTenant, loadTenant, mintRef, randomKeyring, stage, subjectId } from '@waggle/ingest/testing/harness';
import { version, v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { EXIT, main } from './cli/main';
import { replayErasures } from './tasks/erasure-replay';
import { createWorkerHarness, insertRow, type WorkerHarness } from './testing/harness';

// TM-D-01 and GF-17: an erasure removes a person everywhere, and restoring an older database does not bring
// anybody back. The restore is simulated by putting the deleted rows back, which is what a restore does.

const demo = loadTenant('org_hive_demo');
const other = loadTenant('org_non_hive');
const goal = demo.text('program_stage', 'key', 2);
const TABLES = ['event', 'event_dedupe', 'touch', 'conversion', 'series_cohort_membership', 'subject', 'erasure_tombstone'] as const;
let h: WorkerHarness;

beforeAll(async () => {
  h = await createWorkerHarness(inject('templateDatabase'), [demo, other]);
  await h.setManifest(demo, ALL_CAPABILITIES);
  await h.setManifest(other, ALL_CAPABILITIES);
});
afterAll(() => h.close());
afterEach(async () => {
  vi.restoreAllMocks();
  for (const { orgId } of [demo, other]) {
    await h.sql(orgId, 'update program set active_attribution_run_id = null, sealed_at = null');
    for (const table of ['attribution_run', 'rollup_daily', ...TABLES]) await h.sql(orgId, `delete from ${table}`);
    await h.sql(orgId, `update organization set status = 'active' where id = $1`, [orgId]);
  }
  await h.sql(demo.orgId, 'delete from graphile_worker._private_jobs');
  for (const bucket of [h.ledger, h.dlq]) for (const key of bucket.keys()) await bucket.remove(key);
});

const rows = (table: string, orgId = demo.orgId) => h.sql(orgId, `select * from ${table}`);
const count = async (table: string, orgId = demo.orgId) => (await rows(table, orgId)).length;
type Snapshot = Record<string, Record<string, unknown>[]>;

async function snapshot(orgId: string): Promise<Snapshot> {
  const saved: Snapshot = {};
  for (const table of TABLES) saved[table] = await rows(table, orgId);
  return saved;
}
async function restore(orgId: string, saved: Snapshot): Promise<void> {
  for (const table of TABLES) await h.sql(orgId, `delete from ${table}`);
  for (const table of [...TABLES].reverse()) {
    // The referrer has to exist before whoever was referred.
    const sorted = [...(saved[table] ?? [])].sort((a, b) => Number(Boolean(a.referrer_subject_id)) - Number(Boolean(b.referrer_subject_id)));
    for (const row of sorted) await insertRow(h, orgId, table, Object.fromEntries(Object.entries(row).map(([name, value]) => [name, isJson(value) ? JSON.stringify(value) : value])));
  }
}
const isJson = (value: unknown) => typeof value === 'object' && value !== null && !(value instanceof Date) && !Array.isArray(value);

/** Subject 1 took part and referred subject 2. */
async function arrange(): Promise<{ erased: string; referred: string; hash: string }> {
  const codes = await h.reasons(demo, [
    bind(1, mintRef(h.env, demo)), stage(1, goal), bind(2, mintRef(h.env, demo), { referrer_subject_id: subjectId(1) }), stage(2, goal),
  ]);
  expect(codes).toEqual(['ok', 'ok', 'ok', 'ok']);
  const subjects = await h.sql<{ id: string; external_subject_id: string; ledger_hash: string; referrer_subject_id: string | null }>(demo.orgId, 'select * from subject');
  const erased = subjects.find((row) => row.external_subject_id === subjectId(1))!;
  const referred = subjects.find((row) => row.external_subject_id === subjectId(2))!;
  expect(referred.referrer_subject_id).toBe(erased.id);
  // Nothing in this lane fills the cohort table, so the rows are seeded (audit-adjudicated).
  for (const [i, hash] of [erased.ledger_hash, referred.ledger_hash].entries()) {
    await insertRow(h, demo.orgId, 'series_cohort_membership', {
      org_id: demo.orgId, id: uuidv7(), series_key: 'spring', cohort_key: `c${i}`, program_id: demo.programId, is_returning: false, ledger_hash: hash,
    });
  }
  h.dlq.put(`quarantine/2026/10/01/${uuidv7()}_1.json`, JSON.stringify({ record: { subject_ledger_hashes: [erased.ledger_hash] } }));
  h.dlq.put(`quarantine/2026/10/01/${uuidv7()}_2.json`, JSON.stringify({ record: { subject_ledger_hashes: [referred.ledger_hash] } }));
  return { erased: erased.id, referred: referred.id, hash: erased.ledger_hash };
}

async function expectErased(erased: string, referred: string, hash: string): Promise<void> {
  expect((await rows('subject')).map((row) => [row.id, row.referrer_subject_id])).toEqual([[referred, null]]);
  for (const table of ['touch', 'conversion']) expect((await rows(table)).map((row) => row.subject_id)).toEqual([referred]);
  expect((await rows('series_cohort_membership')).map((row) => row.ledger_hash === hash)).toEqual([false]);
  const events = await rows('event');
  expect(events.filter((row) => row.subject_id === erased)).toEqual([]);
  expect(events.filter((row) => JSON.stringify(row.payload_json) === '{"erased":true}')).toHaveLength(2);
  expect(events.filter((row) => row.subject_id === referred)).toHaveLength(2);
  expect(await h.sql(demo.orgId, 'select 1 from event_dedupe where subject_id_hash = $1', [hash])).toEqual([]);
}

async function arrive(tenant: GoldenTenant, ...subjects: number[]): Promise<void> {
  expect(await h.reasons(tenant, subjects.map((n) => bind(n, mintRef(h.env, tenant))))).toEqual(subjects.map(() => 'ok'));
}

describe('erasure.process', () => {
  it('deletes the person, unlinks what stays and writes the external entry', async () => {
    const { erased, referred, hash } = await arrange();
    const dedupeRows = await count('event_dedupe');
    await h.reasons(demo, [forget(1, 'erased')]);
    expect(await h.runOnce()).toMatchObject({ status: 'done', failed: 0 });

    await expectErased(erased, referred, hash);
    expect(await count('event_dedupe')).toBe(dedupeRows + 1); // kept, and one more for the request itself
    expect(h.dlq.keys('quarantine/')).toHaveLength(1);
    expect(h.dlq.dump()).not.toContain(hash);

    const [key] = h.ledger.keys();
    expect(h.ledger.keys()).toHaveLength(1);
    const match = /^erasure\/([0-9a-f-]{36})\/(\d{4})\/(\d{2})\/(\d{2})\/(\d{8})T\d{9}Z_([0-9a-f-]{36})\.json$/.exec(key!);
    expect(match?.[1]).toBe(demo.orgId);
    expect(`${match?.[2]}${match?.[3]}${match?.[4]}`).toBe(match?.[5]);
    expect(version(match![6]!)).toBe(7);
    expect(JSON.parse(h.ledger.text(key!))).toMatchObject({ entry_id: match![6], org_id: demo.orgId, identity_namespace: 'origin', ledger_kid: 1, subject_keyed_hash: hash, reason: 'erased' });
    expect(h.ledger.dump()).not.toContain(subjectId(1));

    // The rerun was queued with the deletion and finished within the same run.
    const program = (await rows('program')).find((row) => row.id === demo.programId);
    expect(program?.active_attribution_run_id).toEqual(expect.any(String));
    const credits = await h.sql(demo.orgId, 'select distinct c.subject_id from attribution_credit a join conversion c on c.id = a.conversion_id');
    expect(credits).toEqual([{ subject_id: referred }]);
  });

  it('can be repeated at any point, and leaves one ledger entry', async () => {
    const { erased, referred, hash } = await arrange();
    await h.reasons(demo, [forget(1, 'erased')]);
    const { payload } = (await h.jobs()).find((job) => job.task === 'erasure.process')!;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const broken = { ...h.deps.quarantine, eraseSubject: () => Promise.reject(Object.assign(new Error('secret detail'), { name: 'SlowDown' })) };
    expect(await h.runOnce({ overrides: { quarantine: broken } })).toMatchObject({ failed: 1 });
    const failed = (await h.jobs()).find((job) => job.task === 'erasure.process');
    expect(failed).toMatchObject({ attempts: 1, last_error: expect.stringContaining('SlowDown') });
    expect(failed?.last_error).not.toContain('secret detail');

    await h.sql(demo.orgId, 'delete from graphile_worker._private_jobs');
    await h.sql(demo.orgId, `select graphile_worker.add_job('erasure.process', $1::json)`, [JSON.stringify(payload)]);
    expect(await h.runOnce()).toMatchObject({ failed: 0 });
    await expectErased(erased, referred, hash);
    expect(h.ledger.keys()).toHaveLength(1);
    expect(h.dlq.keys('quarantine/')).toHaveLength(1);
  });

  it('erases nobody without a tombstone', async () => {
    const { erased, hash } = await arrange();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await h.sql(demo.orgId, `select graphile_worker.add_job('erasure.process', $1::json)`, [JSON.stringify({ org_id: demo.orgId, ledger_hash: hash, subject_id: erased })]);
    expect(await h.runOnce()).toMatchObject({ failed: 1 });
    expect(await count('subject')).toBe(2);
    expect(h.ledger.keys()).toEqual([]);
  });

  it('writes one entry per key of the ring, so that rows from before a rotation can be found again', async () => {
    const { erased, referred, hash } = await arrange();
    const old = h.env.ERASURE_LEDGER_KEYS_JSON;
    const rotated = { active_kid: 2, keys: { ...old.keys, ...randomKeyring(2).keys } };
    await h.reasons(demo, [forget(1, 'erased')], { env: { ...h.env, ERASURE_LEDGER_KEYS_JSON: rotated } });
    expect(await h.runOnce()).toMatchObject({ failed: 0 });
    await expectErased(erased, referred, hash);
    const kids = h.ledger.keys().map((key) => (JSON.parse(h.ledger.text(key)) as { ledger_kid: number }).ledger_kid);
    expect(kids.sort()).toEqual([1, 2]);
    expect(await count('erasure_tombstone')).toBe(2); // the runbook compares these two numbers
  });
});

describe('erasure.replay', () => {
  it('keeps everybody erased after a restore, however often it runs', async () => {
    const { erased, referred, hash } = await arrange();
    const backup = await snapshot(demo.orgId);
    await h.reasons(demo, [forget(1, 'erased')]);
    await h.runOnce();
    await restore(demo.orgId, backup);
    expect(await count('subject')).toBe(2);
    expect(await count('erasure_tombstone')).toBe(0);

    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const replay = () => main(['erasure.replay'], h.envSource, { overrides: h.overrides });
    expect(await replay()).toBe(EXIT.ok);
    const summary = JSON.parse(String(log.mock.calls[0]?.[0])) as Record<string, unknown>;
    expect(summary).toMatchObject({
      mode: 'erasure.replay', status: 'complete', orgs: 1, missing_orgs: 0, entries: 1, replayed: 1, next_since: null,
      deleted: { subjects: 1, events: 2, touches: 1, conversions: 1, cohort_rows: 1 },
    });
    expect(JSON.stringify(summary)).not.toContain(hash);
    await expectErased(erased, referred, hash);
    expect(await count('erasure_tombstone')).toBe(1);

    expect(await replay()).toBe(EXIT.ok);
    expect(JSON.parse(String(log.mock.calls[1]?.[0]))).toMatchObject({ status: 'complete', deleted: { subjects: 0, events: 0, touches: 0, conversions: 0, cohort_rows: 0, dedupe_rows: 0 } });
    // An event from a retry queue that is older than the erasure still finds the door closed.
    expect(await h.reasons(demo, [bind(1, mintRef(h.env, demo)), stage(1, goal)])).toEqual(['erased_subject_tombstoned', 'erased_subject_tombstoned']);
    await expectErased(erased, referred, hash);
  });

  it('covers suspended organizations and applies all entries in the order of their UUIDv7', async () => {
    for (const tenant of [demo, other]) await arrive(tenant, 5, 6);
    const backups = [await snapshot(demo.orgId), await snapshot(other.orgId)] as const;
    for (const [tenant, n] of [[demo, 5], [other, 5], [demo, 6]] as const) await h.reasons(tenant, [forget(n, 'erased')]);
    await h.runOnce();
    expect(h.ledger.keys()).toHaveLength(3);
    await restore(demo.orgId, backups[0]);
    await restore(other.orgId, backups[1]);
    await h.sql(other.orgId, `update organization set status = 'suspended' where id = $1`, [other.orgId]);

    const applied: string[] = [];
    const listed = await h.deps.erasureLedger.listEntries({ sinceIso: '1970-01-01T00:00:00Z', orgId: demo.orgId });
    const summary = await replayErasures(h.deps);
    for (const { orgId } of [demo, other]) applied.push(...(await h.sql<{ external_subject_id: string }>(orgId, 'select external_subject_id from subject')).map((row) => row.external_subject_id));
    expect(summary).toMatchObject({ status: 'complete', orgs: 2, entries: 3, replayed: 3, deleted: { subjects: 3 } });
    expect(applied).toEqual([subjectId(6)]); // the one person nobody asked to erase
    const ids = listed.entries.map((entry) => entry.entry_id);
    expect(ids).toEqual([...ids].sort());
  });

  it('goes on from next_since after it ran out of time', async () => {
    await arrive(demo, 5, 6);
    const backup = await snapshot(demo.orgId);
    for (const n of [5, 6]) await h.reasons(demo, [forget(n, 'erased')]);
    await h.runOnce();
    await restore(demo.orgId, backup);

    const stop = new AbortController();
    const listEntries: typeof h.deps.erasureLedger.listEntries = async (params) => {
      const page = await h.deps.erasureLedger.listEntries(params);
      if (page.nextCursor === null) stop.abort();
      return page;
    };
    const first = await replayErasures({ ...h.deps, erasureLedger: { ...h.deps.erasureLedger, listEntries } }, { signal: stop.signal });
    expect(first).toMatchObject({ status: 'incomplete', entries: 2, replayed: 0, next_since: expect.stringMatching(/Z$/) });
    expect(await replayErasures(h.deps, { since: first.next_since! })).toMatchObject({ status: 'complete', entries: 2, deleted: { subjects: 2 } });
    expect(await count('subject')).toBe(0);
  });

  it('finds a restored subject whose hash had not been stored yet', async () => {
    await arrive(demo, 5);
    const backup = await snapshot(demo.orgId);
    await h.reasons(demo, [forget(5, 'erased')]);
    await h.runOnce();
    await restore(demo.orgId, backup);
    await h.sql(demo.orgId, 'update subject set ledger_hash = null');
    expect(await replayErasures(h.deps)).toMatchObject({ deleted: { subjects: 1 } });
    expect(await count('subject')).toBe(0);
  });

  it('counts an organization that the restored database does not know', async () => {
    const orgId = '01940000-0000-7000-8000-0000000000ee';
    await h.deps.erasureLedger.appendEntry({
      erased_at: '2026-10-01T00:00:00.000Z', org_id: orgId, identity_namespace: 'origin', ledger_kid: 1, subject_keyed_hash: `el_v1_${'a'.repeat(64)}`, reason: 'erased',
    });
    expect(await replayErasures(h.deps)).toMatchObject({ status: 'complete', orgs: 1, missing_orgs: 1, entries: 1, replayed: 0 });
  });
});
