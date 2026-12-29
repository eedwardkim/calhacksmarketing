import type { AttributionCreditRow } from '@waggle/contracts/domain';
import { ATTRIBUTION_VIEWS, type AttributionView } from '@waggle/contracts/enums';
import type { Kysely } from 'kysely';
import pg from 'pg';
import { v7 as uuidv7, version as uuidVersion } from 'uuid';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { lockAttributionProgram, writeAttributionRun, type WriteAttributionRunInput } from './attribution-runs';
import type { Database } from './database';
import { createAppWebPool, createAppWorkerPool, createDb } from './pools';
import { withTenantTx } from './tenant';
import { createScratchDatabase, type ScratchDatabase } from './testing/scratch';
import { inTenant, pgFailure, seedTenant, type SeededTenant } from './testing/seed';

const CONVERSIONS = 1_000; // x 5 views = 5,000 credits, more than one statement can carry at 14 parameters each

let scratch: ScratchDatabase;
let migrator: pg.Client;
let web: Kysely<Database>;
let worker: Kysely<Database>;
let t: SeededTenant;
let other: SeededTenant;
let conversions: string[];

beforeAll(async () => {
  scratch = await createScratchDatabase(inject('templateDatabase'));
  migrator = new pg.Client({ connectionString: scratch.migratorUrl });
  await migrator.connect();
  t = await seedTenant(migrator, 'tenant-a', '7K3QXMT');
  other = await seedTenant(migrator, 'tenant-b', '7K3QXMT');
  conversions = Array.from({ length: CONVERSIONS }, () => uuidv7());
  await inTenant(migrator, t.orgId, () => migrator.query(
    `insert into conversion (org_id, id, program_id, subject_id, stage_id, instance_key, entered_at, current_state)
     select $1, c, $2, $3, $4, c::text, now(), 'active' from unnest($5::uuid[]) as c`,
    [t.orgId, t.programId, t.subjectId, t.stageId, conversions]));
  web = createDb(createAppWebPool({ connectionString: scratch.appWebUrl, max: 3 }));
  worker = createDb(createAppWorkerPool({ connectionString: scratch.appWorkerUrl, max: 2 }));
});
afterAll(async () => {
  await Promise.all([web?.destroy(), worker?.destroy(), migrator?.end()]);
  await scratch?.drop();
});
beforeEach(() => inTenant(migrator, t.orgId, async () => {
  await migrator.query('update program set active_attribution_run_id = null');
  await migrator.query('delete from attribution_run');
}));

const base = (runId: string, conversionId: string, view: AttributionView) => ({
  org_id: t.orgId, run_id: runId, program_id: t.programId, conversion_id: conversionId, view, mixed_integrity: false,
});
const unattributed = (runId: string, conversionId: string, view: AttributionView): AttributionCreditRow => ({
  ...base(runId, conversionId, view), credit_kind: 'unattributed', touch_id: null, ref_integrity: null,
  source_bucket_id: null, placement_ref_id: null, campaign_id: null, credit_micros: 1_000_000,
});
const attributed = (runId: string, conversionId: string, view: AttributionView, micros: number): AttributionCreditRow => ({
  ...base(runId, conversionId, view), credit_kind: 'attributed', touch_id: uuidv7(), ref_integrity: 'signed_click',
  source_bucket_id: t.bucketId, placement_ref_id: t.placementId, campaign_id: null, credit_micros: micros,
});

function run(credits: (runId: string) => AttributionCreditRow[], overrides: Partial<WriteAttributionRunInput> = {}): WriteAttributionRunInput {
  const runId = overrides.runId ?? uuidv7();
  return {
    orgId: t.orgId, programId: t.programId, modelVersion: 'v1', codeSha: 'test', windowDays: 30,
    ingestionWatermark: '2026-06-01T00:00:00Z', startedAt: '2026-06-01T00:00:01Z', credits: credits(runId), ...overrides, runId,
  };
}
const oneCredit = (runId: string) => [unattributed(runId, conversions[0] as string, 'first_touch')];
const write = (input: WriteAttributionRunInput, db: Kysely<Database> = web) => withTenantTx(db, t.orgId, (trx) => writeAttributionRun(trx, input));
const state = () => withTenantTx(web, t.orgId, async (trx) => ({
  runs: Object.fromEntries((await trx.selectFrom('attribution_run').select(['id', 'status']).execute()).map(({ id, status }) => [id, status])),
  active: (await trx.selectFrom('program').select('active_attribution_run_id').where('id', '=', t.programId).executeTakeFirstOrThrow()).active_attribution_run_id,
}));

describe('writeAttributionRun', () => {
  it('stores the run with its credits and activates it, for either runtime role', async () => {
    for (const db of [web, worker]) {
      const input = run((id) => [attributed(id, conversions[0] as string, 'linear', 333_334), attributed(id, conversions[0] as string, 'linear', 666_666), ...oneCredit(id)]);
      await write(input, db);
      const { stored, credits } = await withTenantTx(web, t.orgId, async (trx) => ({
        stored: await trx.selectFrom('attribution_run').selectAll().where('id', '=', input.runId).executeTakeFirstOrThrow(),
        credits: await trx.selectFrom('attribution_credit').selectAll().where('run_id', '=', input.runId).orderBy('id').execute(),
      }));
      expect(stored).toMatchObject({ program_id: t.programId, status: 'committed', window_days: 30, ingestion_watermark: new Date('2026-06-01T00:00:00Z') });
      expect(stored.committed_at).toBeInstanceOf(Date);
      expect(credits.map(({ id: _id, ...credit }) => credit)).toEqual(input.credits);
      expect(credits.map(({ id }) => uuidVersion(id))).toEqual([7, 7, 7]);
      expect((await state()).active).toBe(input.runId);
    }
  });

  it('supersedes the previous run and leaves failed runs and other programs alone', async () => {
    const failed = uuidv7();
    const foreign = uuidv7();
    const [sibling, siblingRun] = [uuidv7(), uuidv7()];
    const seedRun = (tenant: SeededTenant, id: string, status: string, programId = tenant.programId) => inTenant(migrator, tenant.orgId, () => migrator.query(
      `insert into attribution_run (org_id, id, program_id, model_version, code_sha, window_days, ingestion_watermark, status, started_at) values ($1, $2, $3, 'v1', 'test', 30, now(), $4, now())`,
      [tenant.orgId, id, programId, status]));
    await seedRun(t, failed, 'failed');
    await seedRun(other, foreign, 'committed');
    // Row level security hides the other tenant anyway; only a second program of the same one tests the filters.
    await inTenant(migrator, t.orgId, () => migrator.query(
      `insert into program (org_id, id, slug, name, timezone, currency, audience_age_policy) values ($1, $2, 'sibling', 'Sibling', 'UTC', 'USD', 'adult_18_plus')`, [t.orgId, sibling]));
    await seedRun(t, siblingRun, 'committed', sibling);
    const siblingPointer = async () => (await inTenant(migrator, t.orgId, () => migrator.query('select active_attribution_run_id as id from program where id = $1', [sibling]))).rows;
    await inTenant(migrator, t.orgId, () => migrator.query('update program set active_attribution_run_id = $1 where id = $2', [siblingRun, sibling]));

    const [first, second] = [run(oneCredit), run(oneCredit)];
    await write(first);
    await write(second);
    expect(await state()).toEqual({ runs: { [failed]: 'failed', [siblingRun]: 'committed', [first.runId]: 'superseded', [second.runId]: 'committed' }, active: second.runId });
    expect(await siblingPointer()).toEqual([{ id: siblingRun }]);
    const { rows } = await inTenant(migrator, other.orgId, () => migrator.query('select id, status from attribution_run'));
    expect(rows).toEqual([{ id: foreign, status: 'committed' }]);
  });

  it('accepts a program without conversions and uppercase identifiers', async () => {
    const input = run(() => []);
    await write({ ...input, orgId: t.orgId.toUpperCase(), programId: t.programId.toUpperCase(), runId: input.runId.toUpperCase() });
    expect(await state()).toEqual({ runs: { [input.runId]: 'committed' }, active: input.runId });
  });

  it('writes more credits than fit into one statement', async () => {
    const input = run((id) => conversions.flatMap((conversion) => ATTRIBUTION_VIEWS.map((view) => unattributed(id, conversion, view))));
    await write(input);
    const { rows } = await inTenant(migrator, t.orgId, () => migrator.query(
      `select count(*)::int as credits, count(distinct id)::int as ids, count(distinct conversion_id)::int as conversions from attribution_credit where run_id = $1`, [input.runId]));
    expect(rows).toEqual([{ credits: 5_000, ids: 5_000, conversions: CONVERSIONS }]);
  });

  it.each([
    ['too little', (id: string) => [attributed(id, conversions[0] as string, 'linear', 999_999)]],
    ['too much', (id: string) => [attributed(id, conversions[0] as string, 'linear', 600_000), attributed(id, conversions[0] as string, 'linear', 400_001)]],
    ['one view short while another is exact', (id: string) => [...oneCredit(id), attributed(id, conversions[0] as string, 'last_touch', 1)]],
    ['one conversion short while the view total is even', (id: string) => [attributed(id, conversions[0] as string, 'linear', 1_000_000), attributed(id, conversions[1] as string, 'linear', 0)]],
    ['not a number', (id: string) => [attributed(id, conversions[0] as string, 'linear', Number.NaN)]],
  ])('refuses credits that sum to %s, before writing anything', async (_name, credits) => {
    const previous = run(oneCredit);
    await write(previous);
    // Swallowing the error inside the transaction must not commit half a run either.
    await withTenantTx(web, t.orgId, async (trx) => {
      await expect(writeAttributionRun(trx, run(credits))).rejects.toThrow(/micros, expected 1000000/);
    });
    expect(await state()).toEqual({ runs: { [previous.runId]: 'committed' }, active: previous.runId });
  });

  it('refuses credits of another run, program or organization', async () => {
    for (const field of ['run_id', 'program_id', 'org_id'] as const) {
      const input = run((id) => oneCredit(id).map((credit) => ({ ...credit, [field]: uuidv7() })));
      await expect(write(input)).rejects.toThrow(/belongs to another/);
    }
    expect((await state()).runs).toEqual({});
  });

  it('cannot write into another tenant, whatever the input says', async () => {
    const input = run(() => [], { orgId: other.orgId, programId: other.programId });
    expect((await pgFailure(write(input))).code).toBe('42501');
  });

  it('keeps the previous run active when a later statement fails', async () => {
    const previous = run(oneCredit);
    await write(previous);
    const unknownConversion = run((id) => [unattributed(id, uuidv7(), 'linear')]);
    expect((await pgFailure(write(unknownConversion))).code).toBe('23503');
    expect(await state()).toEqual({ runs: { [previous.runId]: 'committed' }, active: previous.runId });
  });

  it('serializes writers of one program on the canonical lock key', async () => {
    const holder = new pg.Client({ connectionString: scratch.migratorUrl });
    await holder.connect();
    try {
      await holder.query('begin');
      await holder.query(`select pg_advisory_xact_lock(hashtextextended($1::uuid::text || ':' || $2::uuid::text, 0))`, [t.orgId, t.programId]);
      const inputs = [run(oneCredit), run(oneCredit)];
      const writes = Promise.all(inputs.map((input) => write(input)));
      await waitForAdvisoryWaiters(holder, 2);
      expect((await state()).runs).toEqual({});
      await holder.query('commit');
      await writes;

      const { runs, active } = await state();
      expect(Object.values(runs).sort()).toEqual(['committed', 'superseded']);
      expect(runs[active as string]).toBe('committed');
    } finally {
      await holder.end();
    }
  });

  it('takes the same lock however the caller spells the ids', async () => {
    await withTenantTx(web, t.orgId, async (trx) => {
      await lockAttributionProgram(trx, t.orgId.toUpperCase(), t.programId.toUpperCase());
      const { rows } = await migrator.query(`select pg_try_advisory_xact_lock(hashtextextended($1::uuid::text || ':' || $2::uuid::text, 0)) as free`, [t.orgId, t.programId]);
      expect(rows).toEqual([{ free: false }]);
    });
  });

  it('cannot restore the credit of an opted-out person when reruns lock before they read', async () => {
    const conversion = conversions[0] as string;
    const touchId = uuidv7();
    await inTenant(migrator, t.orgId, () => migrator.query(
      `insert into touch (org_id, id, program_id, subject_id, placement_ref_id, touch_type, touch_class, click_origin, carried_by, ref_integrity, registry_status, is_nurture, arrived_at, bound_at)
       values ($1, $2, $3, $4, $5, 'click', 'click', 'origin_arrival', 'cookie', 'registry_bare', 'verified', false, now(), now())`,
      [t.orgId, touchId, t.programId, t.subjectId, t.placementId]));

    const rerun = (db: Kysely<Database>, afterRead?: () => Promise<void>) => withTenantTx(db, t.orgId, async (trx) => {
      await lockAttributionProgram(trx, t.orgId.toUpperCase(), t.programId);
      const touch = await trx.selectFrom('touch').select('id').where('subject_id', '=', t.subjectId).executeTakeFirst();
      await afterRead?.();
      const input = run((id) => [touch ? attributed(id, conversion, 'linear', 1_000_000) : unattributed(id, conversion, 'linear')]);
      await writeAttributionRun(trx, input);
      return { runId: input.runId, sawTouch: touch !== undefined };
    });

    let second: ReturnType<typeof rerun> | undefined;
    const first = await rerun(web, async () => {
      await inTenant(migrator, t.orgId, () => migrator.query('delete from touch where id = $1', [touchId])); // the opt-out
      second = rerun(worker); // the rerun it enqueues
      await waitForAdvisoryWaiters(migrator, 1);
    });
    expect(first.sawTouch).toBe(true);
    const last = await second;
    expect(last?.sawTouch).toBe(false);
    expect(await state()).toEqual({ runs: { [first.runId]: 'superseded', [last?.runId as string]: 'committed' }, active: last?.runId });
  });

  async function waitForAdvisoryWaiters(client: pg.Client, expected: number) {
    for (let i = 0; i < 200; i += 1) {
      const { rows } = await client.query<{ n: number }>(
        `select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted and database = (select oid from pg_database where datname = current_database())`);
      if (rows[0]?.n === expected) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`expected ${expected} writers to wait for the advisory lock`);
  }
});
