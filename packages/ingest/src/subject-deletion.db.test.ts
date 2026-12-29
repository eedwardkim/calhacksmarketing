import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { formatLedgerHash } from '@waggle/contracts/ledger';
import { createHmac } from 'node:crypto';
import { createIngestPipelinePort } from './index';
import {
  ALL_CAPABILITIES, arrival, bind, createIngestHarness, forget, type IngestHarness, loadTenant, mintRef, NOON, randomKeyring, stage, subjectId, type TestEvent,
} from './testing/harness';

const demo = loadTenant('org_hive_demo');
const other = loadTenant('org_non_hive');
const goalStage = demo.text('program_stage', 'key', 2);
let h: IngestHarness;

beforeAll(async () => {
  h = await createIngestHarness(inject('templateDatabase'), [demo, other]);
  await h.setManifest(demo, ALL_CAPABILITIES);
});
afterAll(() => h.close());
afterEach(async () => {
  vi.restoreAllMocks();
  await h.setManifest(demo, ALL_CAPABILITIES);
  for (const table of ['event', 'event_dedupe', 'rollup_daily', 'touch', 'conversion', 'series_cohort_membership', 'subject', 'erasure_tombstone']) await h.sql(demo.orgId, `delete from ${table}`);
  await h.sql(demo.orgId, 'delete from graphile_worker._private_jobs');
});

const subject = async (n: number) => (await h.sql(demo.orgId, 'select * from subject where external_subject_id = $1', [subjectId(n)]))[0];
const jobs = () =>
  h.sql(demo.orgId, `select t.identifier as task, j.payload, j.key from graphile_worker._private_jobs j join graphile_worker._private_tasks t on t.id = j.task_id order by j.id`);
const eventsOfType = (type: string) => h.sql(demo.orgId, 'select * from event where event_type = $1 order by occurred_at, id', [type]);

describe('hard erasure (GF-17)', () => {
  it('writes the tombstone, marks the subject and hands the deletion to the worker', async () => {
    expect(await h.reasons(demo, [bind(1, mintRef(h.env, demo)), stage(1, goalStage), forget(1, 'erased')])).toEqual(['ok', 'ok', 'ok']);
    const row = await subject(1);
    expect(row).toMatchObject({ opted_out_at: null });
    expect(row?.deleted_at).toBeInstanceOf(Date);
    expect(await h.sql(demo.orgId, 'select ledger_hash, identity_namespace, reason from erasure_tombstone')).toEqual([{ ledger_hash: row?.ledger_hash, identity_namespace: 'origin', reason: 'erased' }]);
    expect(await jobs()).toEqual([{
      task: 'erasure.process',
      key: `${demo.orgId}:erasure:${String(row?.ledger_hash)}`,
      payload: { ledger_hash: row?.ledger_hash, identity_namespace: 'origin', subject_id: row?.id, program_id: demo.programId, org_id: demo.orgId },
    }]);
    // Nothing on the way to the worker names the subject in the clear.
    expect(JSON.stringify([await jobs(), await eventsOfType('subject.deleted')])).not.toContain(subjectId(1));
  });

  it('computes the hash of V3 §5.4', async () => {
    await h.reasons(demo, [forget(2, 'erased')]);
    const ring = h.env.ERASURE_LEDGER_KEYS_JSON;
    const key = Buffer.from(ring.keys[String(ring.active_kid)]!.key_b64, 'base64');
    const mac = createHmac('sha256', key).update(`waggle.erasure.v1\0${demo.orgId}\0origin\0${subjectId(2)}`).digest('hex');
    const expected = formatLedgerHash(ring.active_kid, mac);
    expect(await h.sql(demo.orgId, 'select ledger_hash from erasure_tombstone')).toEqual([{ ledger_hash: expected }]);
    const port = createIngestPipelinePort({ db: h.db, env: h.env, erasureLedger: { hashSubjectId: () => expect.unreachable('needs ledger storage') } });
    expect(await port.checkTombstone(demo.orgId, expected)).toBe(true);
    expect(await port.checkTombstone(other.orgId, expected)).toBe(false);
  });

  it('blocks every later event, live or replayed, and never brings the subject back', async () => {
    const early = { ...stage(1, goalStage), event_id: 'before-erasure' };
    await h.reasons(demo, [early, forget(1, 'erased')]);
    // What the worker does: the subject row and the link from its events are gone.
    await h.sql(demo.orgId, 'delete from conversion');
    await h.sql(demo.orgId, 'update event_dedupe set subject_id_hash = null');
    await h.sql(demo.orgId, 'delete from subject');
    const attempts: TestEvent[] = [
      early, bind(1, mintRef(h.env, demo)), stage(1, goalStage), forget(1, 'opt_out'), forget(1, 'erased'),
      { event_type: 'reminder.assigned', payload: { identity_namespace: 'origin', external_subject_id: subjectId(1), campaign_key: 'nudge', run_id: '01940000-0000-7000-8000-00000000abcd', arm: 'sent' } },
    ];
    expect(await h.reasons(demo, attempts)).toEqual(attempts.map(() => 'erased_subject_tombstoned'));
    expect(await h.sql(demo.orgId, 'select 1 from subject')).toEqual([]);
    expect(await h.sql(demo.orgId, 'select 1 from touch')).toEqual([]);
  });

  it('reads a retry of the same erasure as a duplicate', async () => {
    const event = { ...forget(1, 'erased'), event_id: 'erase-1' };
    expect(await h.reasons(demo, [event, event])).toEqual(['ok', 'duplicate_event']);
    expect(await jobs()).toHaveLength(1);
  });

  it('does not recreate an erased referrer', async () => {
    await h.reasons(demo, [forget(7, 'erased')]);
    expect(await h.reasons(demo, [bind(8, mintRef(h.env, demo), { referrer_subject_id: subjectId(7) }), stage(9, goalStage, 'entered', { referrer_subject_id: subjectId(7) })])).toEqual(['ok', 'ok']);
    expect(await subject(7)).toBeUndefined();
    expect(await subject(8)).toMatchObject({ referrer_subject_id: null });
    expect(await h.sql(demo.orgId, 'select touch_type from touch')).toEqual([{ touch_type: 'click' }]);
  });

  it('survives a rotation of the ledger key', async () => {
    const old = h.env.ERASURE_LEDGER_KEYS_JSON;
    const rotated = { active_kid: 2, keys: { ...old.keys, ...randomKeyring(2).keys } };
    const env = { ...h.env, ERASURE_LEDGER_KEYS_JSON: rotated };
    await h.reasons(demo, [forget(1, 'erased')]);
    expect(await h.reasons(demo, [stage(1, goalStage)], { env })).toEqual(['erased_subject_tombstoned']);
    // An erasure after the rotation is still in force once the old key is gone.
    expect(await h.reasons(demo, [forget(2, 'erased')], { env })).toEqual(['ok']);
    expect(await h.reasons(demo, [stage(2, goalStage)], { env: { ...env, ERASURE_LEDGER_KEYS_JSON: { active_kid: 2, keys: { 2: rotated.keys[2]! } } } })).toEqual(['erased_subject_tombstoned']);
  });

  it('wins against events of the same subject that arrive at the same time', async () => {
    const db = h.connect(6);
    for (let round = 0; round < 5; round++) {
      const n = 50 + round;
      await Promise.all([h.reasons(demo, [forget(n, 'erased')], { db }), ...Array.from({ length: 5 }, () => h.reasons(demo, [stage(n, goalStage), bind(n, mintRef(h.env, demo))], { db }))]);
      const alive = await h.sql(demo.orgId, `select 1 from subject where external_subject_id = $1 and deleted_at is null`, [subjectId(n)]);
      expect(alive).toEqual([]);
    }
  });
});

describe('source-linking opt-out (GF-17)', () => {
  const inlineRef = () => ({ ref: mintRef(h.env, demo), via: demo.refCode, utm: { source: 'list' } });

  it('forgets where the person came from and keeps the conversion as Unattributed', async () => {
    const ref = mintRef(h.env, demo);
    await h.reasons(demo, [arrival(ref), bind(1, ref, { via: demo.refCode, referrer_subject_id: subjectId(3) }), stage(1, goalStage, 'entered', { inline_ref: inlineRef() }), bind(2, ref)]);
    const before = await subject(1);
    await h.sql(demo.orgId, `insert into series_cohort_membership (org_id, id, series_key, cohort_key, program_id, origin_bucket_id, is_returning, ledger_hash)
      values ($1, gen_random_uuid(), 'series', 'one', $2, $3, false, $4), ($1, gen_random_uuid(), 'series', 'two', $2, $3, false, null)`, [demo.orgId, demo.programId, demo.bucketId, before?.ledger_hash]);

    expect(await h.reasons(demo, [forget(1, 'opt_out', { requested_at: '2026-10-01T14:00:00+02:00' })])).toEqual(['ok']);
    expect(await subject(1)).toMatchObject({ opted_out_at: new Date(NOON), deleted_at: null, referrer_subject_id: null, ledger_hash: before?.ledger_hash });
    expect(await h.sql(demo.orgId, 'select 1 from touch where subject_id = $1', [before?.id])).toEqual([]);
    expect(await h.sql(demo.orgId, 'select current_state from conversion where subject_id = $1', [before?.id])).toEqual([{ current_state: 'active' }]);
    expect(await h.sql(demo.orgId, 'select 1 from erasure_tombstone')).toEqual([]);
    expect(await h.sql(demo.orgId, 'select cohort_key, origin_bucket_id, ledger_hash from series_cohort_membership order by 1')).toEqual([
      { cohort_key: 'one', origin_bucket_id: null, ledger_hash: before?.ledger_hash }, { cohort_key: 'two', origin_bucket_id: demo.bucketId, ledger_hash: null },
    ]);
    expect(await jobs()).toEqual([{ task: 'attribution.rerun', key: `${demo.orgId}:attribution:${demo.programId}`, payload: { program_id: demo.programId, org_id: demo.orgId } }]);

    // Its events lose the subject and the click in one step. Everyone else's stay as they were.
    const second = await subject(2);
    for (const type of ['stage.entered', 'touch.bound']) {
      const [mine] = (await eventsOfType(type)).filter((row) => row.subject_id !== second?.id);
      expect(mine).toMatchObject({ subject_id: null, ref_code: null, click_id: null, link_version_id: null });
      expect(Object.keys(mine?.payload_json as object)).not.toEqual(expect.arrayContaining([expect.stringMatching(/^(inline_ref|ref|via|utm|ref_code|click_id)$/)]));
    }
    expect((await eventsOfType('arrival'))[0]).toMatchObject({ ref_code: demo.refCode, click_id: expect.any(String) });
    expect((await eventsOfType('touch.bound')).filter((row) => row.subject_id === second?.id)).toMatchObject([{ ref_code: demo.refCode }]);
    expect(await h.sql(demo.orgId, 'select 1 from event_dedupe where subject_id_hash = $1', [before?.ledger_hash])).toEqual([]);
  });

  it('keeps counting conversions afterwards without any trace of their source', async () => {
    const entered = { ...stage(1, goalStage, 'entered', { inline_ref: inlineRef(), referrer_subject_id: subjectId(4) }), event_id: 'after-opt-out' };
    expect(await h.reasons(demo, [forget(1, 'opt_out'), entered, bind(1, mintRef(h.env, demo)), stage(1, goalStage, 'withdrawn')])).toEqual(['ok', 'ok', 'opted_out_subject', 'ok']);
    expect(await h.sql(demo.orgId, 'select current_state from conversion')).toEqual([{ current_state: 'withdrawn' }]);
    expect(await h.sql(demo.orgId, 'select 1 from touch')).toEqual([]);
    expect(await subject(4)).toBeUndefined();
    for (const row of await eventsOfType('stage.entered')) {
      expect(row).toMatchObject({ subject_id: null, ref_code: null, click_id: null, link_version_id: null, ref_integrity: null });
      expect(row.payload_json).not.toHaveProperty('inline_ref');
    }
    expect(await h.sql(demo.orgId, 'select 1 from event_dedupe where subject_id_hash is not null')).toEqual([]);
    // The markers outlive the link, so a replay is still a replay.
    expect(await h.reasons(demo, [entered])).toEqual(['duplicate_event']);
  });

  it('keeps the first opt-out time and never one from the future', async () => {
    await h.reasons(demo, [forget(1, 'opt_out', { requested_at: '2030-01-01T00:00:00Z' })]);
    expect((await subject(1))?.opted_out_at).toEqual(new Date('2026-12-01T00:00:00Z'));
    expect(await h.reasons(demo, [forget(1, 'opt_out')])).toEqual(['ok']);
    expect((await subject(1))?.opted_out_at).toEqual(new Date('2026-12-01T00:00:00Z'));
  });

  it('is superseded by a later erasure', async () => {
    expect(await h.reasons(demo, [forget(1, 'opt_out'), forget(1, 'erased'), stage(1, goalStage)])).toEqual(['ok', 'ok', 'erased_subject_tombstoned']);
    expect((await jobs()).map((job) => job.task)).toEqual(['erasure.process']);
  });

  it('queues a new run while an earlier one holds the job key', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await h.reasons(demo, [bind(1, mintRef(h.env, demo)), bind(2, mintRef(h.env, demo)), forget(1, 'opt_out')]);
    await h.sql(demo.orgId, `update graphile_worker._private_jobs set locked_at = now(), locked_by = 'worker'`);
    expect(await h.reasons(demo, [forget(2, 'opt_out')])).toEqual(['ok']);
    const waiting = await h.sql(demo.orgId, 'select payload from graphile_worker._private_jobs where locked_at is null');
    expect(waiting).toEqual([{ payload: { program_id: demo.programId, org_id: demo.orgId } }]);
  });
});

describe('capabilities', () => {
  it('erases and opts out only for connections that declare it', async () => {
    await h.setManifest(demo, { ...ALL_CAPABILITIES, supports_erasure_webhook: false });
    expect(await h.reasons(demo, [forget(1, 'erased'), forget(1, 'opt_out')])).toEqual(['capability_disabled', 'ok']);
    await h.setManifest(demo, { ...ALL_CAPABILITIES, supports_opt_out: false });
    expect(await h.reasons(demo, [forget(2, 'opt_out'), forget(2, 'erased')])).toEqual(['capability_disabled', 'ok']);
  });
});
