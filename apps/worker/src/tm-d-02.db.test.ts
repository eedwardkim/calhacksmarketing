import { loadTenant } from '@waggle/ingest/testing/harness';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { EXIT, main } from './cli/main';
import { replayDeadLetters } from './tasks/r2-replay';
import { createWorkerHarness, edgeClick, peakConnections, shardKey, type WorkerHarness } from './testing/harness';

// TM-D-02: what the edge could not deliver during an outage arrives completely, once, and within the
// connection budget.

const demo = loadTenant('org_hive_demo');
const other = loadTenant('org_non_hive');
const NOW = new Date('2026-10-03T12:00:00Z');
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);
let h: WorkerHarness;

beforeAll(async () => {
  h = await createWorkerHarness(inject('templateDatabase'), [demo, other]);
});
afterAll(() => h.close());
afterEach(async () => {
  vi.restoreAllMocks();
  for (const { orgId } of [demo, other]) for (const table of ['event', 'event_dedupe', 'rollup_daily']) await h.sql(orgId, `delete from ${table}`);
  await h.worker.deleteFrom('r2_replay_object').execute();
  await h.worker.deleteFrom('edge_unknown_ref_daily').execute();
  for (const key of h.dlq.keys()) await h.dlq.remove(key);
});

/** Uploaded at the time in its name, unless told otherwise. */
function putShard(writtenAt: Date, lines: readonly unknown[], uploadedAt = writtenAt): string {
  const key = shardKey(writtenAt);
  h.dlq.put(key, lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n') + '\n', uploadedAt.toISOString());
  return key;
}
const replay = (options: Parameters<typeof replayDeadLetters>[1] = {}) => replayDeadLetters(h.deps, { now: NOW, ...options });
const clicks = async (orgId = demo.orgId) => (await h.sql<{ n: number }>(orgId, 'select coalesce(sum(edge_clicks), 0)::int as n from rollup_daily'))[0]?.n;
const states = () => h.worker.selectFrom('r2_replay_object').selectAll().orderBy('object_key').execute();
/** A click on a ref that no organization knows. */
const miss = (over: Parameters<typeof edgeClick>[1] = {}) =>
  edgeClick(demo, { org_id: null, program_id: null, placement_ref_id: null, click_id: null, ref_integrity: null, registry_status: 'unverified', ref_code: 'ZZZZZZZ', ...over });
const unknownRefs = () => h.sql<{ day: string; hits: number }>(demo.orgId, 'select day::text, hit_count::int as hits from edge_unknown_ref_daily order by day');

describe('the drill', () => {
  it('recovers 200 of 200 events within the connection budget, and nothing twice on a second run', async () => {
    for (let shard = 0; shard < 20; shard += 1) {
      putShard(hoursAgo(shard), Array.from({ length: 10 }, (_, i) => edgeClick(i % 2 ? other : demo)));
    }
    const observer = new pg.Client({ connectionString: h.envSource.WORKER_DATABASE_URL });
    await observer.connect();
    try {
      const { result, peak } = await peakConnections(observer, () => replay());
      expect(result).toMatchObject({ status: 'complete', pending: 20, completed: 20, events: 200, duplicates: 0, quarantined: 0, failed: 0, remaining: 0 });
      expect(peak).toBeGreaterThan(0);
      expect(peak).toBeLessThanOrEqual(25);
    } finally {
      await observer.end();
    }
    expect([await clicks(demo.orgId), await clicks(other.orgId)]).toEqual([100, 100]);

    expect(await replay()).toMatchObject({ status: 'complete', pending: 0, events: 0 });
    // Even with the record of what was done gone, ingest knows every event.
    await h.worker.deleteFrom('r2_replay_object').execute();
    expect(await replay()).toMatchObject({ status: 'complete', completed: 20, events: 0, duplicates: 200 });
    expect([await clicks(demo.orgId), await clicks(other.orgId)]).toEqual([100, 100]);
  });
});

describe('edge.r2_replay', () => {
  it('does not skip an older shard whose upload ends after a newer one was completed', async () => {
    putShard(hoursAgo(1), [edgeClick(demo)]);
    expect(await replay()).toMatchObject({ completed: 1 });
    const late = putShard(hoursAgo(5), [edgeClick(demo)], hoursAgo(0));
    const veryLate = putShard(hoursAgo(50), [edgeClick(demo)], hoursAgo(1)); // named before the window, uploaded inside it
    expect(await replay()).toMatchObject({ status: 'complete', pending: 2, completed: 2 });
    expect((await states()).filter((row) => row.status === 'completed').map((row) => row.object_key)).toEqual(expect.arrayContaining([late, veryLate]));
    expect(await clicks()).toBe(3);
  });

  it('reads an object again when its content has changed', async () => {
    const first = edgeClick(demo);
    const key = putShard(hoursAgo(1), [first]);
    await replay();
    h.dlq.put(key, `${JSON.stringify(first)}\n${JSON.stringify(edgeClick(demo))}\n`);
    expect(await replay()).toMatchObject({ completed: 1, events: 1, duplicates: 1 });
    expect(await states()).toHaveLength(2);
  });

  it('takes over a claim after 900 seconds and not before', async () => {
    const key = putShard(hoursAgo(1), [edgeClick(demo)]);
    const [shard] = (await h.deps.replay.listShards('dlq/2026/10/03/', null, 10)).shards;
    const claim = () => h.deps.replay.claimObject('dlq', key, shard!.etag);
    const age = (seconds: number) => h.worker.updateTable('r2_replay_object').set({ updated_at: new Date(Date.now() - seconds * 1000) }).execute();
    expect(await claim()).toBe('claimed');
    expect(await claim()).toBe('busy');
    await age(890);
    expect(await replay()).toMatchObject({ status: 'incomplete', busy: 1, completed: 0 });
    await age(901);
    expect(await replay()).toMatchObject({ status: 'complete', completed: 1, events: 1 });
    expect(await states()).toMatchObject([{ status: 'completed', attempts: 2, processed_count: 1, quarantined_count: 0, last_error_class: null }]);
    expect(await claim()).toBe('already_completed');
  });

  it('gives each shard to exactly one of several concurrent runs', async () => {
    for (let i = 0; i < 6; i += 1) putShard(hoursAgo(i), [edgeClick(demo), edgeClick(demo)]);
    const [a, b] = await Promise.all([replay(), replay()]);
    expect(a!.completed + b!.completed).toBe(6);
    expect((await states()).every((row) => row.status === 'completed' && row.attempts === 1)).toBe(true);
    expect(await clicks()).toBe(12);
  });

  it('puts what it cannot store into quarantine, without identities, and finishes the shard', async () => {
    const subject = `v1_${'7'.repeat(64)}`;
    const key = putShard(hoursAgo(1), [
      '{"event_id": "someone@example.invalid", broken',
      { ...edgeClick(demo), external_subject_id: subject, identity_namespace: 'origin', contact: 'someone@example.invalid', api_token: 'synthetic-secret' },
      '',
      edgeClick(demo),
      edgeClick(demo, { placement_ref_id: other.placementId }),
    ]);
    expect(await replay()).toMatchObject({ status: 'complete', completed: 1, events: 1, quarantined: 3 });
    const batchId = key.split('/').at(-1)!.replace('.ndjson', '');
    expect(h.dlq.keys('quarantine/')).toEqual([1, 2, 5].map((line) => `quarantine/2026/10/03/${batchId}_${line}.json`));
    const stored = h.dlq.keys('quarantine/').map((name) => h.dlq.text(name));
    for (const leak of [subject, 'someone', '@', 'synthetic-secret', 'api_token', 'contact']) expect(stored.join()).not.toContain(leak);
    expect(stored.map((text) => (JSON.parse(text) as { error_class: string }).error_class)).toEqual(['invalid_json', 'invalid_schema', 'forbidden_scope']);
    // An erasure can still find the record of this person.
    const hashes = (JSON.parse(stored[1]!) as { record: { subject_ledger_hashes: string[] } }).record.subject_ledger_hashes;
    expect(await h.deps.quarantine.eraseSubject(hashes)).toMatchObject({ deleted: 1 });
    expect(await states()).toMatchObject([{ status: 'completed', processed_count: 1, quarantined_count: 3 }]);
  });

  it('keeps a shard for the next run when the database refuses an event', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    putShard(hoursAgo(1), [edgeClick(demo), edgeClick(demo)]);
    const broken = { ...h.deps.replay, replayShard: () => Promise.reject(Object.assign(new Error('10.0.0.1 refused'), { code: 'ECONNREFUSED' })) };
    expect(await replayDeadLetters({ ...h.deps, replay: broken }, { now: NOW })).toMatchObject({ status: 'incomplete', failed: 1, completed: 0 });
    expect(await states()).toMatchObject([{ status: 'failed', last_error_class: 'ECONNREFUSED' }]);
    expect(await replay()).toMatchObject({ status: 'complete', events: 2 });
    expect(await states()).toMatchObject([{ status: 'completed', attempts: 2, last_error_class: null }]);
  });

  it('stops after 200 shards, continues in the next run, and never lets failing shards block new ones', async () => {
    const ingested: string[] = [];
    const fake = { ...h.deps.replay, replayShard: async (shard: { objectKey: string }) => (ingested.push(shard.objectKey), { processed: 1, duplicates: 0, quarantined: 0 }) };
    const deps = { ...h.deps, replay: fake };
    for (let i = 0; i < 205; i += 1) putShard(new Date(hoursAgo(1).getTime() + i * 1000), ['{}']);
    const failing = h.dlq.keys('dlq/')[0]!;
    const { etag } = (await h.dlq.list({ prefix: failing, pageToken: null, limit: 1 })).objects[0]!;
    await h.deps.replay.claimObject('dlq', failing, etag);
    await h.deps.replay.markObjectFailed('dlq', failing, etag, 'boom');
    expect(await replayDeadLetters(deps, { now: NOW })).toMatchObject({ status: 'incomplete', pending: 205, completed: 200, remaining: 5 });
    expect(ingested).not.toContain(failing);
    expect(await replayDeadLetters(deps, { now: NOW })).toMatchObject({ status: 'complete', pending: 5, completed: 5, remaining: 0 });
    expect(new Set(ingested).size).toBe(205);
  });

  it('raises an alert for unfinished shards outside the window and leaves them to an operator', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const old = putShard(hoursAgo(60), [edgeClick(demo)]);
    expect(await replay()).toMatchObject({ pending: 0 });
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/ALERT dead_letter_shards_outside_lookback .*"shards":1/));
    expect(await replay({ prefixes: [`${old.split('/').slice(0, 5).join('/')}/`] })).toMatchObject({ status: 'complete', completed: 1, events: 1 });
    error.mockClear();
    await replay();
    expect(error).not.toHaveBeenCalled();
  });
});

describe('hits on unknown refs', () => {
  it('are counted per day, once, and never written into a tenant', async () => {
    putShard(hoursAgo(1), [miss(), edgeClick(demo), miss({ occurred_at: '2026-10-02T00:00:00Z' })]);
    putShard(hoursAgo(2), [miss()]);
    expect(await replay()).toMatchObject({ status: 'complete', completed: 2, events: 4, unknown_refs: 3, quarantined: 0 });
    const expected = [{ day: '2026-10-01', hits: 2 }, { day: '2026-10-02', hits: 1 }];
    expect(await unknownRefs()).toEqual(expected);
    expect(await clicks()).toBe(1);
    for (const { orgId } of [demo, other]) expect(await h.sql(orgId, `select 1 from event where ref_code = 'ZZZZZZZ'`)).toEqual([]);

    expect(await replay()).toMatchObject({ status: 'complete', pending: 0, unknown_refs: 0 });
    expect(await unknownRefs()).toEqual(expected);
  });

  it('are counted once when the shard fails halfway and is started again', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    putShard(hoursAgo(1), [miss(), edgeClick(demo), miss()]);
    const breaksOnLine3: typeof h.deps.replay.replayShard = (shard, onRecord) =>
      h.deps.replay.replayShard(shard, async (record, line) => {
        if (line === 3) throw Object.assign(new Error('connection lost'), { code: 'ECONNRESET' });
        return onRecord(record, line);
      });
    expect(await replayDeadLetters({ ...h.deps, replay: { ...h.deps.replay, replayShard: breaksOnLine3 } }, { now: NOW })).toMatchObject({ status: 'incomplete', failed: 1, unknown_refs: 0 });
    expect(await unknownRefs()).toEqual([]);
    expect(await replay()).toMatchObject({ status: 'complete', completed: 1, events: 2, duplicates: 1, unknown_refs: 2 });
    expect(await unknownRefs()).toEqual([{ day: '2026-10-01', hits: 2 }]);
    expect(await clicks()).toBe(1);
  });

  it('leave the shard unfinished when they cannot be counted', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    putShard(hoursAgo(1), [miss()]);
    await h.sql(demo.orgId, 'revoke insert on edge_unknown_ref_daily from app_worker');
    try {
      expect(await replay()).toMatchObject({ status: 'incomplete', failed: 1, completed: 0, unknown_refs: 0 });
    } finally {
      await h.sql(demo.orgId, 'grant insert on edge_unknown_ref_daily to app_worker');
    }
    expect(await states()).toMatchObject([{ status: 'failed', last_error_class: 'pg_42501', processed_count: 0, processed_at: null }]);
    expect(await replay()).toMatchObject({ status: 'complete', completed: 1, unknown_refs: 1 });
    expect(await unknownRefs()).toEqual([{ day: '2026-10-01', hits: 1 }]);
  });

  it('are taken back when the completion of their shard does not commit', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    putShard(hoursAgo(1), [miss()]);
    // Deferred, so it refuses at the commit, when the hits have already been added.
    await h.sql(demo.orgId, `
      create function refuse_completion() returns trigger language plpgsql as $$ begin raise exception 'refused' using errcode = '40001'; end $$;
      create constraint trigger refuse_completion after update on r2_replay_object deferrable initially deferred
        for each row when (new.status = 'completed') execute function refuse_completion()`);
    try {
      expect(await replay()).toMatchObject({ status: 'incomplete', failed: 1, completed: 0, unknown_refs: 0 });
    } finally {
      await h.sql(demo.orgId, 'drop function refuse_completion() cascade');
    }
    expect(await states()).toMatchObject([{ status: 'failed', last_error_class: 'pg_40001' }]);
    expect(await unknownRefs()).toEqual([]);
    expect(await replay()).toMatchObject({ status: 'complete', completed: 1, unknown_refs: 1 });
    expect(await unknownRefs()).toEqual([{ day: '2026-10-01', hits: 1 }]);
  });

  it('are counted once per event_id, and not at all when they are invalid', async () => {
    const repeated = miss();
    putShard(hoursAgo(1), [repeated, repeated, miss({ occurred_at: '2026-10-04T00:00:00Z' }), miss({ occurred_at: '2020-01-01T00:00:00Z' }), miss({ is_nurture: true })]);
    expect(await replay()).toMatchObject({ status: 'complete', completed: 1, events: 1, duplicates: 1, quarantined: 3, unknown_refs: 1 });
    expect(await unknownRefs()).toEqual([{ day: '2026-10-01', hits: 1 }]);
    const reasons = h.dlq.keys('quarantine/').map((name) => (JSON.parse(h.dlq.text(name)) as { error_class: string }).error_class);
    expect(reasons).toEqual(['future_timestamp', 'invalid_timestamp', 'invalid_schema']);
    expect(await states()).toMatchObject([{ status: 'completed', processed_count: 2, quarantined_count: 3 }]);
  });

  it('are one group per host, however its id is spelled', async () => {
    const hit = miss();
    putShard(hoursAgo(1), [hit, miss({ host_id: String(hit.host_id).toUpperCase() })]);
    expect(await replay()).toMatchObject({ status: 'complete', completed: 1, events: 2, unknown_refs: 2 });
    expect(await unknownRefs()).toEqual([{ day: '2026-10-01', hits: 2 }]);
  });

  it('are counted by one run only when a second one takes over the lease and completes the shard first', async () => {
    putShard(hoursAgo(1), [miss(), edgeClick(demo)]);
    let second: Awaited<ReturnType<typeof replay>> | undefined;
    const overtaken: typeof h.deps.replay.replayShard = async (shard, onRecord) => {
      const result = await h.deps.replay.replayShard(shard, onRecord);
      await h.worker.updateTable('r2_replay_object').set({ updated_at: new Date(Date.now() - 901_000) }).execute();
      second = await replay();
      return result;
    };
    const first = await replayDeadLetters({ ...h.deps, replay: { ...h.deps.replay, replayShard: overtaken } }, { now: NOW });
    expect(second).toMatchObject({ status: 'complete', completed: 1, unknown_refs: 1 });
    expect(first).toMatchObject({ status: 'incomplete', completed: 0, busy: 1, failed: 0, unknown_refs: 0 });
    expect(await unknownRefs()).toEqual([{ day: '2026-10-01', hits: 1 }]);
    // The late run changes nothing about the finished shard either.
    expect(await states()).toMatchObject([{ status: 'completed', attempts: 2, processed_count: 2 }]);
    expect(await clicks()).toBe(1);
  });
});

describe('the backfill command', () => {
  it('replays exactly the given hours, however old they are, and reports when nothing is left', async () => {
    putShard(new Date('2026-03-01T04:10:00Z'), [edgeClick(demo), edgeClick(demo)]);
    putShard(new Date('2026-03-01T05:10:00Z'), [edgeClick(demo)]);
    putShard(new Date('2026-03-01T06:10:00Z'), [edgeClick(demo)]);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const backfill = () => main(['edge.r2_replay', '--prefix', 'dlq/2026/03/01/04/', '--prefix', 'dlq/2026/03/01/05/'], h.envSource, { overrides: h.overrides });
    expect(await backfill()).toBe(EXIT.ok);
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({ mode: 'edge.r2_replay', status: 'complete', pending: 2, completed: 2, events: 3, remaining: 0 });
    expect(await clicks()).toBe(3);
    expect(await backfill()).toBe(EXIT.ok);
    expect(JSON.parse(String(log.mock.calls[1]?.[0]))).toMatchObject({ status: 'complete', pending: 0 });
  });
});

it('never uses the web role for its records', async () => {
  await expect(h.db.selectFrom('r2_replay_object').selectAll().execute()).rejects.toMatchObject({ code: '42501' });
});
