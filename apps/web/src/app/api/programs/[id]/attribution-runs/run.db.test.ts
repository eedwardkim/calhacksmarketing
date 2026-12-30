import { createAttributionEnginePort } from '@waggle/attribution';
import { createRateLimitPort } from '@waggle/auth';
import type { AttributionCreditRow, AttributionInput } from '@waggle/contracts/domain';
import { ATTRIBUTION_VIEWS, type Role } from '@waggle/contracts/enums';
import { lockAttributionProgram, withTenantTx } from '@waggle/db';
import { sql } from 'kysely';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { EACH_TENANT, otherTenant, untilWaiting, whileInsertsFail } from '../../../links/testing';
import { APP_ORIGIN, call, createHarness, type Harness, idOf, NO_LIMIT, type TenantName, TENANTS } from '../../_shared/testing';
import { createAttributionRunHandlers } from './handlers';
import { arrange, creditsOf, daysBefore, run } from './testing';

// Only handlers without injected dependencies read these two, as the route does in production.
const webEnv = vi.hoisted((): { GIT_SHA?: string; BETTER_AUTH_URL?: string } => ({}));
vi.mock('../../../../../lib/env', () => ({ getWebEnv: () => webEnv }));
vi.mock('../../../../../lib/container', () => ({
  getContainer: () => ({ db: harness.db, authGuard: harness.deps.authGuard, attribution: createAttributionEnginePort(), rateLimit: NO_LIMIT }),
}));

const PROGRAM = idOf('hive', 'program');
const SECOND_PROGRAM = idOf('hive', 'program', { series_key: undefined }); // the organization's second program has no series

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness();
  for (const { tenant } of EACH_TENANT) await addConversions(tenant);
});
afterAll(() => harness?.close());

/** Three conversions: one without a touch, one with a single touch and one whose seven touches do not divide evenly. */
async function addConversions(tenant: TenantName) {
  const { subject, touch, conversion } = arrange(harness, tenant);
  for (const touches of [0, 1, 7]) {
    const person = await subject();
    for (let day = 1; day <= touches; day += 1) await touch(person, daysBefore(day));
    await conversion(person);
  }
}

interface StoredRun extends Record<string, unknown> {
  id: string;
  status: string;
  window_days: number;
  active: boolean;
}
const runsOf = (tenant: TenantName, programId = idOf(tenant, 'program')) =>
  harness.sql<StoredRun>(
    TENANTS[tenant].org_id,
    `select r.id, r.status, r.window_days, r.id is not distinct from p.active_attribution_run_id as active
     from attribution_run r join program p on p.org_id = r.org_id and p.id = r.program_id where p.id = $1 order by r.id`,
    [programId],
  );

/** Runs, credits and active runs of both tenants as text, so that two snapshots compare byte for byte. */
async function state() {
  const read = (tenant: TenantName) => harness.sql(TENANTS[tenant].org_id, `
    select 'run' as kind, id, t::text as row from attribution_run t
    union all select 'credit', id, t::text from attribution_credit t
    union all select 'program', id, active_attribution_run_id::text from program order by kind, id`);
  return { hive: await read('hive'), nonHive: await read('nonHive') };
}

async function withoutEffect<T>(request: () => Promise<T>): Promise<T> {
  const before = await state();
  const result = await request();
  expect(await state()).toEqual(before);
  return result;
}

async function succeed(tenant: TenantName, options: Parameters<typeof run>[2] = {}) {
  const response = await run(harness, tenant, options);
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return response.body as { attribution_run_id: string; window_days: number; conversion_count: number };
}

describe.each(EACH_TENANT)('$tenant', ({ tenant }) => {
  it('commits one run at a time, and each conversion adds up to one in every view', async () => {
    const others = (await state())[otherTenant(tenant)];
    const { attribution_run_id: previous } = await succeed(tenant);
    const { attribution_run_id: id, conversion_count } = await succeed(tenant);
    expect(conversion_count).toBe(3);
    const runs = await runsOf(tenant);
    expect(runs.filter(({ status, active }) => status === 'committed' || active)).toMatchObject([{ id, status: 'committed', active: true }]);
    expect(runs.find((stored) => stored.id === previous)).toMatchObject({ status: 'superseded', active: false });

    const totals = await harness.sql<{ conversion_id: string; view: string; total: number }>(
      TENANTS[tenant].org_id,
      'select conversion_id, view, sum(credit_micros)::int as total from attribution_credit where run_id = $1 group by conversion_id, view',
      [id],
    );
    expect(totals).toHaveLength(3 * ATTRIBUTION_VIEWS.length);
    expect(new Set(totals.map(({ view }) => view))).toEqual(new Set(ATTRIBUTION_VIEWS));
    expect(totals.every(({ total }) => total === 1_000_000)).toBe(true);
    expect((await state())[otherTenant(tenant)]).toEqual(others);
  });

  it.each([{ body: { window_days: 7 }, days: 7 }, { body: { window_days: 30 }, days: 30 }, { body: { window_days: 60 }, days: 60 }, { body: {}, days: 30 }])(
    'stores a window of $days days for $body', async ({ body, days }) => {
      const { attribution_run_id: id, window_days } = await succeed(tenant, { body });
      expect(window_days).toBe(days);
      expect((await runsOf(tenant)).find((stored) => stored.id === id)).toMatchObject({ window_days: days });
    },
  );

  it('commits one run when two overlap, and answers the other at once', async () => {
    const before = await runsOf(tenant);
    const { first, second } = await withTenantTx(harness.db, TENANTS[tenant].org_id, async (trx) => {
      await sql`select 1 from program where id = ${idOf(tenant, 'program')} for update`.execute(trx);
      const pending = run(harness, tenant); // has the lock of the program, and waits to make itself the active run
      await untilWaiting(harness, tenant, 1);
      // Wrapped in an object: an async function would otherwise wait for the run that waits for this row.
      return { first: pending, second: await run(harness, tenant) };
    });
    const answers = [await first, second];
    expect(answers.map(({ status }) => status).sort()).toEqual([201, 409]);
    expect(second).toMatchObject({ status: 409, body: { error: { code: 'attribution_run_in_progress' } } });
    const added = (await runsOf(tenant)).filter(({ id }) => !before.some((stored) => stored.id === id));
    expect(added).toMatchObject([{ id: answers[0]?.body.attribution_run_id, status: 'committed', active: true }]);
    expect((await runsOf(tenant)).filter(({ status, active }) => status === 'committed' || active)).toEqual(added);
  });

  it.each<[string, (input: AttributionInput) => AttributionCreditRow[]]>([
    ['throws', () => { throw new Error('synthetic failure'); }],
    ['loses credit', (input) => createAttributionEnginePort().computeRunCredits(input).map((row) => ({ ...row, credit_micros: 1 }) as AttributionCreditRow)],
  ])('keeps the previous run active when the engine %s', async (_, computeRunCredits) => {
    const { attribution_run_id: previous } = await succeed(tenant);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { status } = await withoutEffect(() => run(harness, tenant, {}, { computeRunCredits }));
    log.mockRestore();
    expect(status).toBe(500);
    expect((await runsOf(tenant)).filter(({ active }) => active)).toMatchObject([{ id: previous, status: 'committed' }]);
  });

  it('keeps the previous run active when the credits cannot be stored', async () => {
    await succeed(tenant);
    const { status } = await withoutEffect(() => whileInsertsFail(harness, tenant, 'attribution_credit', () => run(harness, tenant)));
    expect(status).toBe(500);
  });

  it("answers 404 for another tenant's program just as for a missing one", async () => {
    const foreign = await withoutEffect(() => run(harness, tenant, { id: idOf(otherTenant(tenant), 'program') }));
    const missing = await run(harness, tenant, { id: uuidv7() });
    expect(foreign).toMatchObject({ status: 404, body: { error: { code: 'not_found' } } });
    expect(foreign.body).toEqual(missing.body);
  });
});

it('a program without conversions gets an empty run and leaves the other programs alone', async () => {
  const { attribution_run_id: first } = await succeed('hive');
  const { attribution_run_id: id, conversion_count } = await succeed('hive', { id: SECOND_PROGRAM });
  expect(conversion_count).toBe(0);
  expect(await runsOf('hive', SECOND_PROGRAM)).toEqual([{ id, status: 'committed', window_days: 30, active: true }]);
  expect(await harness.sql(TENANTS.hive.org_id, 'select 1 from attribution_credit where run_id = $1', [id])).toEqual([]);
  expect((await runsOf('hive')).filter(({ active }) => active)).toMatchObject([{ id: first, status: 'committed' }]);
});

describe('the lock of the program (V3 §6)', () => {
  const lock = (trx: Parameters<typeof lockAttributionProgram>[0], tenant: TenantName) =>
    lockAttributionProgram(trx, TENANTS[tenant].org_id.toUpperCase(), idOf(tenant, 'program').toUpperCase());

  it('is the one that the worker waits for: while it is held, a request is refused before it reads anything', async () => {
    const computeRunCredits = vi.fn();
    const response = await withoutEffect(() =>
      withTenantTx(harness.db, TENANTS.hive.org_id, async (trx) => {
        await lock(trx, 'hive');
        return run(harness, 'hive', {}, { computeRunCredits });
      }));
    expect(response).toMatchObject({ status: 409, body: { error: { code: 'attribution_run_in_progress' } } });
    expect(computeRunCredits).not.toHaveBeenCalled();
  });

  it('is free again afterwards, and the next run sees what was written in the meantime', async () => {
    const { subject, touch, conversion } = arrange(harness, 'hive');
    const person = await subject();
    const goal = await conversion(person);
    const late = await withTenantTx(harness.db, TENANTS.hive.org_id, async (trx) => {
      await lock(trx, 'hive');
      expect((await run(harness, 'hive')).status).toBe(409);
      return touch(person, daysBefore(1));
    });
    await succeed('hive');
    expect((await creditsOf(harness, 'hive', goal)).last_touch).toMatchObject([{ credit_kind: 'attributed', touch_id: late }]);
  });

  it('belongs to one program: another program and another organization are not held up', async () => {
    const statuses = await withTenantTx(harness.db, TENANTS.hive.org_id, async (trx) => {
      await lock(trx, 'hive');
      return [(await run(harness, 'hive', { id: SECOND_PROGRAM })).status, (await run(harness, 'nonHive')).status];
    });
    expect(statuses).toEqual([201, 201]);
  });
});

describe('the limit of six runs per minute', () => {
  beforeEach(() => harness.sql(TENANTS.hive.org_id, 'delete from rate_limit_bucket'));

  /** Never starts so close to the end of a window that the requests would fall into two. */
  const inOneWindow = async () => {
    const left = 60_000 - (Date.now() % 60_000);
    if (left < 10_000) await new Promise((resolve) => setTimeout(resolve, left + 50));
  };

  it('answers the seventh request with the time to wait, and counts each program on its own', { timeout: 60_000 }, async () => {
    const limited = (options = {}) => run(harness, 'hive', options, createAttributionEnginePort(), createRateLimitPort({ db: harness.db }));
    await inOneWindow();
    for (let n = 1; n <= 6; n += 1) expect((await limited()).status).toBe(201);
    const seventh = await withoutEffect(limited);
    expect(seventh).toMatchObject({ status: 429, body: { error: { code: 'rate_limited' } } });
    expect(Number(seventh.headers.get('retry-after'))).toSatisfy((seconds: number) => Number.isInteger(seconds) && seconds >= 1 && seconds <= 60);
    expect((await limited({ id: SECOND_PROGRAM })).status).toBe(201);
  });

  it('counts only requests that were allowed and valid', async () => {
    const consume = vi.fn(NO_LIMIT.consume);
    const send = (options: Parameters<typeof run>[2]) => run(harness, 'hive', options, createAttributionEnginePort(), { consume });
    await send({ body: { window_days: 14 } });
    await send({ caller: { tenant: 'hive', role: 'analyst' } });
    expect(consume).not.toHaveBeenCalled();
    await send({});
    expect(consume.mock.calls).toEqual([[TENANTS.hive.org_id, `attribution.run:${PROGRAM}`, 6, 60]]);
  });
});

describe('the commit that a run stores (V3 §9.5)', () => {
  const COMMIT = '0a1b2c3d'.repeat(5);
  const commitOf = async ({ POST }: ReturnType<typeof createAttributionRunHandlers>) => {
    const { status, body } = await call(POST, { caller: { tenant: 'hive', role: 'marketer' }, id: PROGRAM, body: {} });
    expect(status).toBe(201);
    const [stored] = await harness.sql<{ code_sha: string }>(
      TENANTS.hive.org_id, 'select code_sha from attribution_run where id = $1', [body.attribution_run_id],
    );
    return stored?.code_sha;
  };

  it.each([{ GIT_SHA: COMMIT, stored: COMMIT }, { GIT_SHA: undefined, stored: 'unknown' }])('is $stored when GIT_SHA is $GIT_SHA', async ({ GIT_SHA, stored }) => {
    Object.assign(webEnv, { GIT_SHA, BETTER_AUTH_URL: APP_ORIGIN });
    expect(await commitOf(createAttributionRunHandlers())).toBe(stored);
  });

  it.each([{ codeSha: COMMIT, stored: COMMIT }, { codeSha: undefined, stored: 'unknown' }])('is $stored when $codeSha is injected', async ({ codeSha, stored }) => {
    webEnv.GIT_SHA = 'f'.repeat(40);
    expect(await commitOf(createAttributionRunHandlers({ ...harness.deps, attribution: createAttributionEnginePort(), rateLimit: NO_LIMIT, codeSha }))).toBe(stored);
  });
});

describe('refuses', () => {
  it.each([0, 14, 31, -7, 30.5, '30', null, true, [30]])('window_days %j', async (window_days) => {
    const response = await withoutEffect(() => run(harness, 'hive', { body: { window_days } }));
    expect(response).toMatchObject({ status: 400, body: { error: { code: 'invalid_request' } } });
  });

  it('a field it does not know', async () => {
    expect((await withoutEffect(() => run(harness, 'hive', { body: { window: 7 } }))).status).toBe(400);
  });

  it('a request without a session', async () => {
    const response = await withoutEffect(() => run(harness, 'hive', { caller: null }));
    expect(response).toMatchObject({ status: 401, body: { error: { code: 'unauthorized' } } });
  });

  it.each<Role | null>([null, 'reviewer', 'volunteer', 'partner', 'analyst', 'outreach'])('the role %s', async (role) => {
    const response = await withoutEffect(() => run(harness, 'hive', { caller: { tenant: 'hive', role } }));
    expect(response).toMatchObject({ status: 403, body: { error: { code: 'forbidden' } } });
  });

  it('an owner of another organization, whether or not the program exists', async () => {
    const outsider = { caller: { tenant: 'hive', role: 'owner' }, orgId: TENANTS.nonHive.org_id } as const;
    const existing = await withoutEffect(() => run(harness, 'nonHive', outsider));
    const missing = await run(harness, 'nonHive', { ...outsider, id: uuidv7() });
    expect(existing.status).toBe(403);
    expect([missing.status, missing.body]).toEqual([existing.status, existing.body]);
  });

  it('a malformed program id', async () => {
    expect((await run(harness, 'hive', { id: 'not-an-id' })).status).toBe(404);
  });

  it('a sealed program: only unsealed attribution runs again (V3 §5.4)', async () => {
    await harness.sql(TENANTS.hive.org_id, 'update program set sealed_at = now() where id = $1', [SECOND_PROGRAM]);
    expect((await withoutEffect(() => run(harness, 'hive', { id: SECOND_PROGRAM }))).status).toBe(409);
  });
});

it.each<Role>(['owner', 'admin', 'marketer'])('is open to %s', async (role) => {
  await succeed('hive', { caller: { tenant: 'hive', role } });
});
