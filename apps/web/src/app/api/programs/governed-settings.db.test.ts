import { assignRole } from '@waggle/auth';
import { STEP_UP_MUTATION_MAX_AGE_S } from '@waggle/contracts/constants';
import { ApiErrorDtoSchema } from '@waggle/contracts/dtos';
import type { Role } from '@waggle/contracts/enums';
import { withTenantTx } from '@waggle/db';
import { sql } from 'kysely';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { overlapping } from '../links/testing';
import { call, createHarness, type Harness, idOf, TENANTS } from './_shared/testing';
import { createProgramHandlers } from './handlers';

// privacy_mode, cookie_mode, audience_age_policy and review_window_active.

const ORG = TENANTS.hive.org_id;
const OWNER = idOf('hive', 'auth.user');
let harness: Harness;

beforeAll(async () => {
  harness = await createHarness();
});
afterAll(() => harness?.close());

// Only the clock stands still, so an age of exactly 300 s cannot turn into 301 s during a request.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(async () => {
  vi.useRealTimers();
  await harness.sql(ORG, 'update program set review_window_active = false'); // no test starts with a window left open
});

const M0 = { privacy_mode: 'M0', cookie_mode: 'off', audience_age_policy: 'mixed_or_unknown', review_window_active: false };
type Settings = typeof M0;
type Change = Partial<Settings>;
const M1 = { ...M0, privacy_mode: 'M1' };
const M2 = { ...M0, privacy_mode: 'M2', cookie_mode: 'consent_gated' };

async function newProgram(settings: Settings = M0): Promise<string> {
  const id = uuidv7();
  await harness.sql(
    ORG,
    `insert into program (org_id, id, slug, name, timezone, currency, privacy_mode, cookie_mode, audience_age_policy, review_window_active)
     values ($1, $2, $3, 'Program', 'UTC', 'USD', $4, $5, $6, $7)`,
    [ORG, id, `p-${id}`, settings.privacy_mode, settings.cookie_mode, settings.audience_age_policy, settings.review_window_active],
  );
  return id;
}

const stored = async (id: string) =>
  (await harness.sql(ORG, 'select privacy_mode, cookie_mode, audience_age_policy, review_window_active from program where id = $1', [id]))[0];

interface AuditRow {
  action: string;
  actor_type: string;
  actor_user_id: string;
  target_type: string;
  metadata_json: Record<string, unknown>;
}
const auditOf = (id: string) =>
  harness.sql<AuditRow & { [column: string]: unknown }>(
    ORG, 'select action, actor_type, actor_user_id, target_type, metadata_json from audit_log where target_id = $1 order by action', [id],
  );

/** The values an audit entry recorded on one side of the change, whatever its keys are called exactly. */
const side = ({ metadata_json }: AuditRow, prefix: RegExp) =>
  Object.entries(metadata_json).flatMap(([key, value]) => (prefix.test(key) ? [value] : []));
const BEFORE = /^(from|before|old)/;
const AFTER = /^(to|after|new)/;

const patch = (id: string, body: Change & { name?: string; slug?: string }, caller: { role?: Role | null; signedInSecondsAgo?: number } = {}) =>
  call(createProgramHandlers(harness.deps).item.PATCH, { id, body, caller: { tenant: 'hive', role: 'owner', ...caller } });

async function expectRefused(id: string, before: Settings, answer: Awaited<ReturnType<typeof patch>>, status: number, code?: string) {
  const { error } = ApiErrorDtoSchema.parse(answer.body);
  expect(answer.status).toBe(status);
  if (code) expect(error.code).toBe(code);
  expect(await stored(id)).toEqual(before);
  expect(await auditOf(id)).toEqual([]);
}

const CHANGES: { name: string; from: Settings; change: Change; action: string }[] = [
  { name: 'privacy_mode', from: M0, change: { privacy_mode: 'M1' }, action: 'privacy_mode.changed' },
  { name: 'privacy_mode with cookie_mode', from: M0, change: { privacy_mode: 'M2', cookie_mode: 'on' }, action: 'privacy_mode.changed' },
  { name: 'cookie_mode', from: M2, change: { cookie_mode: 'on' }, action: 'privacy_mode.changed' },
  { name: 'audience_age_policy', from: M1, change: { audience_age_policy: 'adult_18_plus' }, action: 'privacy_mode.changed' },
  { name: 'review_window_active', from: M0, change: { review_window_active: true }, action: 'review_window.changed' },
  { name: 'review_window_active back', from: { ...M0, review_window_active: true }, change: { review_window_active: false }, action: 'review_window.changed' },
];

describe.each(CHANGES)('changing $name', ({ from, change, action }) => {
  const fields = Object.keys(change) as (keyof Settings)[];

  it.each<Role>(['owner', 'admin'])('works for role %s 300 s after sign-in and is audited with before and after', async (role) => {
    const id = await newProgram(from);
    const { status, body } = await patch(id, change, { role, signedInSecondsAgo: STEP_UP_MUTATION_MAX_AGE_S });
    expect(status).toBe(200);
    expect(body).toMatchObject({ ...from, ...change });
    expect(await stored(id)).toEqual({ ...from, ...change });

    const entries = await auditOf(id);
    expect(entries).toMatchObject([{ action, actor_type: 'user', actor_user_id: OWNER, target_type: 'program' }]);
    for (const field of fields) {
      expect(side(entries[0]!, BEFORE)).toContain(from[field]);
      expect(side(entries[0]!, AFTER)).toContain(change[field]);
    }
  });

  it('asks for a new sign-in after 301 s', async () => {
    const id = await newProgram(from);
    await expectRefused(id, from, await patch(id, change, { signedInSecondsAgo: 301 }), 403, 'step_up_required');
  });

  it.each<Role | null>(['marketer', 'outreach', 'analyst', 'reviewer', 'volunteer', 'partner', null])('is refused to role %s', async (role) => {
    const id = await newProgram(from);
    await expectRefused(id, from, await patch(id, change, { role }), 403, 'forbidden');
  });

  it('writes no audit entry when the value is already set', async () => {
    const id = await newProgram(from);
    const same = Object.fromEntries(fields.map((field) => [field, from[field]]));
    expect((await patch(id, same)).status).toBe(200);
    expect(await stored(id)).toEqual(from);
    expect(await auditOf(id)).toEqual([]);
  });
});

it('writes one entry of each kind when both change together', async () => {
  const id = await newProgram(M1);
  expect((await patch(id, { privacy_mode: 'M0', review_window_active: true })).status).toBe(200);
  expect((await auditOf(id)).map(({ action }) => action)).toEqual(['privacy_mode.changed', 'review_window.changed']);
});

it('rolls back the change and its audit entry when another field of the request is refused', async () => {
  const [id, other] = [await newProgram(M0), await newProgram(M0)];
  await expectRefused(id, M0, await patch(id, { privacy_mode: 'M1', review_window_active: true, slug: `p-${other}` }), 409);
});

it('leaves ordinary settings editable 301 s after sign-in', async () => {
  const id = await newProgram(M1);
  expect((await patch(id, { name: 'Renamed' }, { signedInSecondsAgo: 301 })).status).toBe(200);
  expect(await auditOf(id)).toEqual([]);
});

describe('combinations the schema forbids', () => {
  const UNDER_18 = 'under_18_forced_m0';

  it.each<{ from: Settings; change: Change }>([
    { from: M0, change: { cookie_mode: 'on' } },
    { from: M0, change: { privacy_mode: 'M2' } },
    { from: M1, change: { cookie_mode: 'consent_gated' } },
    { from: M2, change: { cookie_mode: 'off' } },
    { from: M2, change: { privacy_mode: 'M1' } },
    { from: M1, change: { audience_age_policy: UNDER_18 } },
    { from: M2, change: { audience_age_policy: UNDER_18 } },
    { from: { ...M0, audience_age_policy: UNDER_18 }, change: { privacy_mode: 'M1' } },
  ])('PATCH $change on $from.privacy_mode/$from.cookie_mode/$from.audience_age_policy is a 422', async ({ from, change }) => {
    const id = await newProgram(from);
    await expectRefused(id, from, await patch(id, change), 422);
  });

  const create = (settings: Record<string, unknown>, caller: { role?: Role; signedInSecondsAgo?: number } = {}) =>
    call(createProgramHandlers(harness.deps).collection.POST, {
      caller: { tenant: 'hive', role: 'owner', ...caller },
      body: { slug: 'governed', name: 'Governed', timezone: 'UTC', currency: 'USD', audience_age_policy: 'adult_18_plus', ...settings },
    });
  const created = () => harness.sql(ORG, `select id from program where slug = 'governed'`);

  it.each([
    { privacy_mode: 'M0', cookie_mode: 'on' },
    { privacy_mode: 'M2', cookie_mode: 'off' },
    { privacy_mode: 'M1', cookie_mode: 'off', audience_age_policy: UNDER_18 },
    { privacy_mode: 'M2', cookie_mode: 'on', audience_age_policy: UNDER_18 },
  ])('POST %j is a 422', async (settings) => {
    const { status, body } = await create(settings);
    expect(status).toBe(422);
    expect(ApiErrorDtoSchema.safeParse(body).success).toBe(true);
    expect(await created()).toEqual([]);
  });

  it('creating a program follows the same role and sign-in rules', async () => {
    expect(await create({ privacy_mode: 'M1' }, { signedInSecondsAgo: 301 })).toMatchObject({ status: 403, body: { error: { code: 'step_up_required' } } });
    expect(await create({ privacy_mode: 'M1' }, { role: 'marketer' })).toMatchObject({ status: 403, body: { error: { code: 'forbidden' } } });
    expect(await created()).toEqual([]);
    expect(await create({ audience_age_policy: UNDER_18 }, { role: 'admin', signedInSecondsAgo: 300 })).toMatchObject({
      status: 201, body: { privacy_mode: 'M0', cookie_mode: 'off', audience_age_policy: UNDER_18, review_window_active: false },
    });
  });
});

describe('opening the review window', () => {
  async function newReviewer(): Promise<string> {
    const userId = uuidv7();
    await harness.sql(ORG, `insert into auth."user" (id, name, email, "emailVerified") values ($1, 'Synthetic Reviewer', $2, true)`, [userId, `${userId}@example.invalid`]);
    await harness.sql(ORG, `insert into membership (org_id, user_id, role) values ($1, $2, 'reviewer')`, [ORG, userId]);
    return userId;
  }

  // V3 §5.2: nobody may hold reviewer and outreach access to a program while its window is open.
  it('is a 409 while someone holds both reviewer and outreach access', async () => {
    const [id, userId] = [await newProgram(M0), await newReviewer()];
    await harness.sql(ORG, `insert into program_role_grant (org_id, program_id, user_id, role) values ($1, $2, $3, 'outreach')`, [ORG, id, userId]);
    await expectRefused(id, M0, await patch(id, { review_window_active: true }), 409);

    await harness.sql(ORG, 'delete from program_role_grant where user_id = $1', [userId]);
    expect((await patch(id, { review_window_active: true })).status).toBe(200);
  });

  // The mutex of V3 §5.2 is about one person's roles on one program, not about how many programs are in review.
  it('does not depend on the windows of other programs', async () => {
    await newProgram({ ...M0, review_window_active: true });
    expect(await patch(await newProgram(M0), { review_window_active: true })).toMatchObject({ status: 200, body: { review_window_active: true } });
  });

  // The PATCH locks the program row and then waits for the mutex of V3 §5.2. A new grant holds the mutex and
  // then needs FOR KEY SHARE on that row for its foreign key. A row lock that refuses this one is a deadlock (40P01).
  it.each<{ role: Role; status: number }>([
    { role: 'analyst', status: 200 },
    { role: 'outreach', status: 409 },
  ])('lets a role grant that holds the mutex finish first: $status after a new $role grant for a reviewer', async ({ role, status }) => {
    const [id, userId] = [await newProgram(M0), await newReviewer()];
    const { pending } = await withTenantTx(harness.db, ORG, async (trx) => {
      await sql`select pg_advisory_xact_lock(hashtextextended('review_window_mutex:' || ${ORG}::uuid::text, 0))`.execute(trx);
      const response = patch(id, { review_window_active: true });
      await vi.waitFor(async () => {
        const waiting = await harness.sql(ORG, `
          select 1 from pg_locks l join pg_stat_activity a using (pid) where l.locktype = 'advisory' and not l.granted and a.datname = current_database()`);
        expect(waiting).toHaveLength(1);
      }, { timeout: 10_000, interval: 25 });
      // Shorter than deadlock_timeout: the grant must not wait for the PATCH at all.
      await sql`set local lock_timeout = '500ms'`.execute(trx);
      await assignRole(trx, ORG, OWNER, { user_id: userId, program_id: id, role, can_export_contacts: false });
      // Wrapped in an object: an async function would otherwise wait for the response that waits for this lock.
      return { pending: response };
    });
    const answer = await pending;

    expect(await harness.sql(ORG, 'select role from program_role_grant where program_id = $1', [id])).toEqual([{ role }]);
    if (status === 409) return expectRefused(id, M0, answer, status, 'review_window_conflict');
    expect(answer).toMatchObject({ status, body: { review_window_active: true } });
    expect(await auditOf(id)).toMatchObject([{ action: 'review_window.changed', metadata_json: { from: false, to: true } }]);
  });
});

it('queues simultaneous changes of one program, so each audit entry names the value it really replaced', async () => {
  const id = await newProgram(M0);
  const changes: Change[] = [{ privacy_mode: 'M1', cookie_mode: 'off' }, { privacy_mode: 'M2', cookie_mode: 'on' }];
  const answers = await overlapping(harness, 'hive', { table: 'program', id }, changes.map((change) => () => patch(id, change)));
  expect(answers.map(({ status }) => status)).toEqual([200, 200]);

  const entries = (await auditOf(id)).map(({ metadata_json }) => metadata_json);
  expect(entries).toHaveLength(2);
  const first = entries.find((entry) => entry.from_privacy_mode === 'M0');
  const second = entries.find((entry) => entry !== first);
  expect(second).toMatchObject({ from_privacy_mode: first?.to_privacy_mode, from_cookie_mode: first?.to_cookie_mode });
  expect(await stored(id)).toMatchObject({ privacy_mode: second?.to_privacy_mode, cookie_mode: second?.to_cookie_mode });
});
