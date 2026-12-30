import { DISABLED_MANIFEST } from '@waggle/connector-sdk';
import { INGEST_MAX_EVENTS } from '@waggle/contracts/constants';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { v7 as uuidv7 } from 'uuid';
import { batchHttpStatus, ingestEventBatch } from './batch';
import { ALL_CAPABILITIES, bind, createIngestHarness, type IngestHarness, loadTenant, mintRef, NOON, stage, subjectId, type TestEvent } from './testing/harness';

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
  await h.setManifest(demo, ALL_CAPABILITIES);
  await h.sql(demo.orgId, `update connection set status = 'active', program_id = $2 where id = $1`, [demo.connectionId, demo.programId]);
  for (const table of ['event', 'event_dedupe', 'touch', 'conversion', 'subject', 'origin_daily_total']) await h.sql(demo.orgId, `delete from ${table}`);
});

const open = (over: { orgId?: string; apiKeyProgramId?: string | null; connectorId?: string; programKey?: string } = {}) =>
  ingestEventBatch(
    { db: h.db, env: h.env },
    { orgId: over.orgId ?? demo.orgId, apiKeyId: uuidv7(), apiKeyProgramId: over.apiKeyProgramId === undefined ? null : over.apiKeyProgramId, connectorId: over.connectorId ?? demo.connectionId, receivedAt: '2026-12-01T00:00:00.000Z' },
    { schema_version: 1, program_key: over.programKey ?? demo.programKey, batch_id: uuidv7(), sent_at: NOON, events: [{ event_id: 'e1', occurred_at: NOON, provenance: 'origin_measured', ...stage(1, goalStage) }] },
  );
const forbidden = { status: 403, code: 'forbidden_scope' };

describe('who may write to a program', () => {
  it('accepts an agnostic and a matching key', async () => {
    expect((await open()).summary).toEqual({ accepted: 1, duplicate: 0, rejected: 0 });
    expect((await open({ apiKeyProgramId: demo.programId })).summary).toEqual({ accepted: 0, duplicate: 1, rejected: 0 });
  });

  it('refuses keys and connections of another program, and connections that are gone, foreign or not active', async () => {
    const sibling = demo.text('program', 'slug', 1);
    await expect(open({ apiKeyProgramId: demo.programId, programKey: sibling })).rejects.toMatchObject(forbidden);
    await expect(open({ programKey: sibling })).rejects.toMatchObject(forbidden); // the connection is bound
    await expect(open({ connectorId: other.connectionId })).rejects.toMatchObject(forbidden);
    await expect(open({ connectorId: uuidv7() })).rejects.toMatchObject(forbidden);
    for (const status of ['pending', 'error', 'disabled']) {
      await h.sql(demo.orgId, 'update connection set status = $2 where id = $1', [demo.connectionId, status]);
      await expect(open()).rejects.toMatchObject(forbidden);
    }
  });

  it('calls a program unknown only inside the own organization', async () => {
    const unknown = { status: 422, code: 'unknown_program_key' };
    await expect(open({ programKey: 'no-such-program' })).rejects.toMatchObject(unknown);
    // Another tenant's program looks exactly like one that does not exist.
    await expect(open({ programKey: other.programKey })).rejects.toMatchObject(unknown);
  });

  it.each([
    ['a disabled manifest', DISABLED_MANIFEST],
    ['a malformed manifest', { supports_arrival_logging: true }],
  ])('refuses a connection with %s before anything is written', async (_name, manifest) => {
    await h.sql(demo.orgId, 'update connection set capability_manifest_json = $2 where id = $1', [demo.connectionId, manifest]);
    await expect(open()).rejects.toMatchObject(forbidden);
    for (const table of ['event', 'event_dedupe', 'conversion']) expect(await h.sql(demo.orgId, `select 1 from ${table}`)).toEqual([]);
  });

  it('writes nothing of one tenant into the other', async () => {
    await h.reasons(demo, [bind(1, mintRef(h.env, demo)), stage(1, goalStage)]);
    for (const table of ['event', 'event_dedupe', 'conversion', 'touch', 'subject']) expect(await h.sql(other.orgId, `select 1 from ${table}`)).toEqual([]);
  });
});

describe('batch results', () => {
  it('lists every event in order and summarizes them', async () => {
    const response = await h.send(demo, [{ ...stage(1, goalStage), event_id: 'a' }, { ...stage(1, goalStage), event_id: 'b' }, { ...stage(1, 'nope'), event_id: 'c' }]);
    expect(response).toMatchObject({
      summary: { accepted: 1, duplicate: 1, rejected: 1 },
      results: [
        { index: 0, event_id: 'a', status: 'accepted', reason_code: 'ok', retryable: false },
        { index: 1, event_id: 'b', status: 'duplicate', reason_code: 'duplicate_event', retryable: false },
        { index: 2, event_id: 'c', status: 'rejected', reason_code: 'unknown_stage_key', retryable: false },
      ],
    });
  });

  it('maps results to a status that tells the sender what to do', () => {
    const response = (...codes: ('ok' | 'duplicate_event' | 'invalid_schema' | 'internal_error')[]) => ({
      results: codes.map((reason_code, index) => ({
        index, event_id: 'e', reason_code, retryable: reason_code === 'internal_error',
        status: reason_code === 'ok' ? 'accepted' as const : reason_code === 'duplicate_event' ? 'duplicate' as const : 'rejected' as const,
      })),
    });
    expect(batchHttpStatus(response('ok', 'duplicate_event'))).toBe(200);
    expect(batchHttpStatus(response('ok', 'invalid_schema'))).toBe(207);
    expect(batchHttpStatus(response('invalid_schema', 'invalid_schema'))).toBe(422);
    expect(batchHttpStatus(response('internal_error', 'internal_error'))).toBe(503);
    expect(batchHttpStatus(response('internal_error', 'invalid_schema'))).toBe(207);
  });

  it('handles the largest batch well inside the sender timeout', async () => {
    const events = Array.from({ length: INGEST_MAX_EVENTS }, (_, i) => bind(1000 + i, mintRef(h.env, demo)));
    const startedAt = performance.now();
    expect((await h.send(demo, events)).summary.accepted).toBe(INGEST_MAX_EVENTS);
    expect(performance.now() - startedAt).toBeLessThan(15_000);
  });
});

describe('daily totals', () => {
  const totals = (over: Record<string, unknown> = {}): TestEvent => ({
    event_type: 'daily_totals',
    payload: {
      day: '2026-10-01', timezone: demo.text('program', 'timezone'), arrivals_count: 10, binds_count: 5, opt_outs_count: 0,
      stage_counts: { [goalStage]: { entered: 3, active: 2, withdrawn: 1, reversed: 0 } },
      error_counts: { invalid_ref: 0, expired_ref: 0, retired_ref: 0, outbox_error: 0, rate_limited: 0 }, ...over,
    },
  });
  const stored = () => h.sql(demo.orgId, 'select day::text, arrivals_count::int, stage_counts_json from origin_daily_total order by day');

  it('keeps the snapshot that was sent last, in whatever order they arrive', async () => {
    await h.reasons(demo, [totals({ arrivals_count: 12 })], { sentAt: '2026-10-02T10:00:00Z' });
    expect(await h.reasons(demo, [totals({ arrivals_count: 11 })], { sentAt: '2026-10-02T09:00:00Z' })).toEqual(['ok']);
    expect(await stored()).toMatchObject([{ day: '2026-10-01', arrivals_count: 12, stage_counts_json: { [goalStage]: { active: 2 } } }]);
    await h.reasons(demo, [totals({ arrivals_count: 13 })], { sentAt: '2026-10-02T11:00:00Z' });
    expect(await stored()).toMatchObject([{ arrivals_count: 13 }]);
  });

  it('refuses another time zone, unknown stages and the future', async () => {
    expect(await h.reasons(demo, [
      totals({ timezone: 'Europe/Berlin' }), totals({ stage_counts: { nope: { entered: 0, active: 0, withdrawn: 0, reversed: 0 } } }), totals({ day: '2026-12-02' }), totals({ day: '2026-02-30' }),
    ])).toEqual(['invalid_schema', 'unknown_stage_key', 'future_timestamp', 'invalid_schema']);
    expect(await h.reasons(demo, [totals()], { sentAt: '2027-01-01T00:00:00Z' })).toEqual(['future_timestamp']);
    expect(await stored()).toEqual([]);
  });
});

describe('reminders', () => {
  const reminder = (n: number, over: Record<string, unknown> = {}): TestEvent => ({
    event_type: 'reminder.assigned',
    payload: { identity_namespace: 'origin', external_subject_id: subjectId(n), campaign_key: 'nudge-1', run_id: '01940000-0000-7000-8000-00000000abcd', arm: 'holdout', ...over },
  });

  it('assigns a subject once per run and campaign', async () => {
    expect(await h.reasons(demo, [reminder(1), reminder(1, { arm: 'sent' }), reminder(1, { campaign_key: 'nudge-2' }), reminder(2)])).toEqual(['ok', 'duplicate_event', 'ok', 'ok']);
    const keys = await h.sql(demo.orgId, 'select dedupe_key from event_dedupe');
    expect(keys.every((row) => /^ra:01940000-0000-7000-8000-00000000abcd:[0-9a-f]{64}$/.test(String(row.dedupe_key)))).toBe(true);
  });

  it('needs the capability and never stores an address', async () => {
    expect(await h.reasons(demo, [reminder(1, { template_key: 'person@example.invalid' })])).toEqual(['invalid_schema']);
    await h.setManifest(demo, { ...ALL_CAPABILITIES, supports_origin_reminders: false });
    expect(await h.reasons(demo, [reminder(1)])).toEqual(['capability_disabled']);
  });
});
