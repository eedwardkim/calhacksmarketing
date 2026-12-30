import { assignRole } from '@waggle/auth';
import { createConnectorRegistry, createDeliveryWebhookRegistry, DISABLED_MANIFEST } from '@waggle/connector-sdk';
import { STEP_UP_MUTATION_MAX_AGE_S } from '@waggle/contracts/constants';
import { ApiErrorDtoSchema } from '@waggle/contracts/dtos';
import type { Role } from '@waggle/contracts/enums';
import { withTenantTx } from '@waggle/db';
import { sql } from 'kysely';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { overlapping } from '../links/testing';
import { type ConnectionRouteDeps, postConnection } from '../settings/connections/handlers';
import { assertProgramFit, lockConnection } from '../settings/connections/store';
import { orgRoute } from '../settings/roles/_lib/org-request';
import { call, createHarness, type Harness, idOf, TENANTS } from './_shared/testing';
import { createProgramHandlers } from './handlers';

// privacy_mode, cookie_mode, audience_age_policy and review_window_active, and the three settings that follow the
// same rules once a program exists: decision_blindness_enabled, privacy_policy_approved_at and privacy_policy_version.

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

/** What the three further settings are before a test changes them. A PATCH answers with the same form. */
interface Policy {
  decision_blindness_enabled: boolean;
  privacy_policy_approved_at: string | null;
  privacy_policy_version: string | null;
}
const NO_POLICY: Policy = { decision_blindness_enabled: false, privacy_policy_approved_at: null, privacy_policy_version: null };
const POLICY: Policy = { decision_blindness_enabled: true, privacy_policy_approved_at: '2026-08-01T09:30:00.000Z', privacy_policy_version: '2026-08' };
async function newProgramWith(policy: Policy): Promise<string> {
  const id = await newProgram(M0);
  await harness.sql(ORG, 'update program set decision_blindness_enabled = $2, privacy_policy_approved_at = $3, privacy_policy_version = $4 where id = $1', [
    id, policy.decision_blindness_enabled, policy.privacy_policy_approved_at, policy.privacy_policy_version,
  ]);
  return id;
}
async function storedPolicy(id: string): Promise<Policy> {
  const [row] = await harness.sql(ORG, 'select decision_blindness_enabled, privacy_policy_approved_at, privacy_policy_version from program where id = $1', [id]);
  return { ...(row as unknown as Policy), privacy_policy_approved_at: (row?.privacy_policy_approved_at as Date | null)?.toISOString() ?? null };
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

const patch = (id: string, body: Change & Partial<Policy> & { name?: string; slug?: string }, caller: { role?: Role | null; signedInSecondsAgo?: number } = {}) =>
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

const POLICY_CHANGES: { name: string; from: Policy; change: Partial<Policy> }[] = [
  { name: 'decision_blindness_enabled', from: NO_POLICY, change: { decision_blindness_enabled: true } },
  { name: 'decision_blindness_enabled back', from: POLICY, change: { decision_blindness_enabled: false } },
  { name: 'privacy_policy_approved_at', from: NO_POLICY, change: { privacy_policy_approved_at: '2026-09-01T12:00:00.000Z' } },
  { name: 'privacy_policy_approved_at back', from: POLICY, change: { privacy_policy_approved_at: null } },
  { name: 'privacy_policy_version', from: POLICY, change: { privacy_policy_version: '2026-09' } },
  { name: 'privacy_policy_version back', from: POLICY, change: { privacy_policy_version: null } },
];

describe.each(POLICY_CHANGES)('changing $name', ({ from, change }) => {
  async function refused(id: string, answer: Awaited<ReturnType<typeof patch>>, code: string) {
    expect(answer).toMatchObject({ status: 403, body: { error: { code } } });
    expect(await storedPolicy(id)).toEqual(from);
    expect(await auditOf(id)).toEqual([]);
  }

  it.each<Role>(['owner', 'admin'])('works for role %s 300 s after sign-in and is audited with before and after', async (role) => {
    const id = await newProgramWith(from);
    const { status, body } = await patch(id, change, { role, signedInSecondsAgo: STEP_UP_MUTATION_MAX_AGE_S });
    const to = { ...from, ...change };
    expect(status).toBe(200);
    expect(body).toMatchObject(to);
    expect(await storedPolicy(id)).toEqual(to);
    const prefixed = (prefix: string, values: object) => Object.fromEntries(Object.entries(values).map(([field, value]) => [`${prefix}_${field}`, value]));
    const { review_window_active: _separate, ...modes } = M0;
    expect(await auditOf(id)).toEqual([{
      action: 'privacy_mode.changed', actor_type: 'user', actor_user_id: OWNER, target_type: 'program',
      metadata_json: { ...prefixed('from', { ...modes, ...from }), ...prefixed('to', { ...modes, ...to }) },
    }]);
  });

  it('asks for a new sign-in after 301 s', async () => {
    const id = await newProgramWith(from);
    await refused(id, await patch(id, change, { signedInSecondsAgo: 301 }), 'step_up_required');
  });

  it.each<Role | null>(['marketer', 'outreach', 'analyst', 'reviewer', 'volunteer', 'partner', null])('is refused to role %s', async (role) => {
    const id = await newProgramWith(from);
    await refused(id, await patch(id, change, { role }), 'forbidden');
  });

  it('writes no audit entry when the value is already set', async () => {
    const id = await newProgramWith(from);
    const same = Object.fromEntries(Object.keys(change).map((field) => [field, from[field as keyof Policy]]));
    expect((await patch(id, same)).status).toBe(200);
    expect(await storedPolicy(id)).toEqual(from);
    expect(await auditOf(id)).toEqual([]);
  });
});

it('keeps contact data out of the version, because the audit log can never be erased', async () => {
  const id = await newProgramWith(NO_POLICY);
  expect(await patch(id, { privacy_policy_version: 'ask person@example.invalid' })).toMatchObject({ status: 400, body: { error: { code: 'invalid_request' } } });
  expect(await storedPolicy(id)).toEqual(NO_POLICY);
});

it('writes one entry of each kind when both change together', async () => {
  const id = await newProgram(M1);
  expect((await patch(id, { privacy_mode: 'M0', review_window_active: true })).status).toBe(200);
  expect((await auditOf(id)).map(({ action }) => action)).toEqual(['privacy_mode.changed', 'review_window.changed']);
});

it('rolls back the change and its audit entry when another field of the request is refused', async () => {
  const [id, other] = [await newProgram(M0), await newProgram(M0)];
  await expectRefused(id, M0, await patch(id, { privacy_mode: 'M1', slug: `p-${other}` }), 409, 'slug_taken');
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

  it.each([
    [{}, 0], [{ decision_blindness_enabled: false, privacy_policy_version: null }, 0], [{ privacy_mode: 'M1' }, 1],
    [{ decision_blindness_enabled: true }, 1], [{ privacy_policy_approved_at: '2026-08-01T09:30:00Z' }, 1], [{ privacy_policy_version: '2026-08' }, 1],
    [{ privacy_mode: 'M2', cookie_mode: 'on', ...POLICY }, 1],
  ])('POST %j is audited %i time(s)', async (settings, entries) => {
    const { status, body } = await create({ slug: `n-${uuidv7()}`, ...settings });
    expect(status).toBe(201);
    const audit = await auditOf(body.id);
    expect(audit.map(({ action }) => action)).toEqual(Array.from({ length: entries }, () => 'privacy_mode.changed'));
    for (const entry of audit) {
      expect(new Set(side(entry, BEFORE))).toEqual(new Set([null]));
      const { decision_blindness_enabled, privacy_policy_approved_at, privacy_policy_version } = body;
      expect(entry.metadata_json).toMatchObject({
        to_decision_blindness_enabled: decision_blindness_enabled, to_privacy_policy_approved_at: privacy_policy_approved_at, to_privacy_policy_version: privacy_policy_version,
      });
    }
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

describe('a connection for a minor audience', () => {
  const MINORS = { ...DISABLED_MANIFEST, audience_age_policy: 'under_18_forced_m0' as const };
  const DAMAGED = { audience_age_policy: 'adult_18_plus' };
  const LOCKED = 'under_18_requires_m0';

  async function bind(program_id: string | null, manifest: object, status = 'active'): Promise<string> {
    const id = uuidv7();
    await harness.sql(ORG, `insert into connection (org_id, id, program_id, connector_type, display_name, capability_manifest_json, status) values ($1, $2, $3, 'custom', 'Synthetic', $4, $5)`,
      [ORG, id, program_id, JSON.stringify(manifest), status]);
    return id;
  }

  describe.each([['that says so', MINORS], ['whose manifest is damaged', DAMAGED]])('%s', (_, manifest) => {
    it.each(['pending', 'active', 'error'])('keeps its program at M0 while it is %s', async (status) => {
      const id = await newProgram(M0);
      await bind(id, manifest, status);
      await expectRefused(id, M0, await patch(id, { privacy_mode: 'M1' }), 422, LOCKED);
      await expectRefused(id, M0, await patch(id, { privacy_mode: 'M2', cookie_mode: 'on' }), 422, LOCKED);
    });

    it('leaves everything but the mode alone', async () => {
      const id = await newProgram(M0);
      await bind(id, manifest);
      expect((await patch(id, { name: 'Renamed' })).status).toBe(200);
      expect((await patch(id, { audience_age_policy: 'adult_18_plus' })).status).toBe(200);
      expect((await patch(id, { privacy_mode: 'M0', cookie_mode: 'off' })).status).toBe(200);
    });

    it('lets a program that is already in another mode only return to M0', async () => {
      const id = await newProgram(M2);
      await bind(id, manifest);
      await expectRefused(id, M2, await patch(id, { cookie_mode: 'on' }), 422, LOCKED);
      await expectRefused(id, M2, await patch(id, { privacy_mode: 'M1', cookie_mode: 'off' }), 422, LOCKED);
      expect((await patch(id, { name: 'Renamed' })).status).toBe(200);
      expect((await patch(id, { privacy_mode: 'M0', cookie_mode: 'off' })).status).toBe(200);
    });

    it('locks nothing once it is disabled, for another program, or without one', async () => {
      const id = await newProgram(M0);
      await bind(id, manifest, 'disabled');
      await bind(await newProgram(M0), manifest);
      const unbound = await bind(null, manifest);
      expect((await patch(id, { privacy_mode: 'M1' })).status).toBe(200);
      await harness.sql(ORG, 'delete from connection where id = $1', [unbound]);
    });
  });

  it('locks its program even when another connection does not', async () => {
    const id = await newProgram(M0);
    await bind(id, DISABLED_MANIFEST);
    expect((await patch(id, { privacy_mode: 'M1' })).status).toBe(200);
    expect((await patch(id, { privacy_mode: 'M0' })).status).toBe(200);
    await bind(id, MINORS);
    expect(await patch(id, { privacy_mode: 'M1' })).toMatchObject({ status: 422, body: { error: { code: LOCKED } } });
  });

  // The real route, on the same database and with the same callers as the program route.
  const connect = (programId: string) => {
    const unused = () => Promise.reject(new Error('not part of this test'));
    const deps: ConnectionRouteDeps = {
      ...harness.deps, rateLimit: { consume: unused }, vault: { encryptSecret: unused }, wrapKeyVersion: 1, resolveHost: unused,
      appOrigin: 'https://waggle.example.invalid', connectors: createConnectorRegistry([]), deliveryWebhooks: createDeliveryWebhookRegistry([]),
    };
    return call(orgRoute<ConnectionRouteDeps, unknown>(() => deps, postConnection), {
      query: { org_id: ORG }, body: { connector_type: 'custom', display_name: 'Synthetic', program_id: programId, capability_manifest: MINORS },
    });
  };
  const connectionsOf = (programId: string) => harness.sql(ORG, 'select id from connection where program_id = $1', [programId]);
  const blocked = (count: number) => vi.waitFor(async () => {
    const [waiting] = await harness.sql<{ n: number }>(ORG, `
      select count(distinct l.pid)::int as n from pg_locks l join pg_stat_activity a using (pid) where not l.granted and a.datname = current_database()`);
    expect(waiting?.n).toBe(count);
  }, { timeout: 10_000, interval: 25 });

  /** Stops `first` right before its audit entry, its last write, starts `second`, and then lets both finish. */
  async function inOrder<A, B>(first: () => Promise<A>, second: () => Promise<B>): Promise<[A, B]> {
    const GATE = 7_001;
    await harness.sql(ORG, `
      create function wait_at_gate() returns trigger language plpgsql as $$ begin perform pg_advisory_xact_lock_shared(${GATE}); return new; end $$;
      create trigger wait_at_gate before insert on audit_log for each row execute function wait_at_gate()`);
    try {
      const { pending } = await withTenantTx(harness.db, ORG, async (trx) => {
        await sql`select pg_advisory_xact_lock(${GATE}::bigint)`.execute(trx);
        const one = first();
        await blocked(1);
        const two = second();
        await blocked(2);
        return { pending: Promise.all([one, two]) };
      });
      return await pending;
    } finally {
      await harness.sql(ORG, 'drop function wait_at_gate() cascade');
    }
  }

  it('is seen by a mode change that waited for it', async () => {
    const id = await newProgram(M0);
    const [connection, mode] = await inOrder(() => connect(id), () => patch(id, { privacy_mode: 'M1' }));
    expect(connection.status).toBe(201);
    await expectRefused(id, M0, mode, 422, LOCKED);
    expect(await connectionsOf(id)).toHaveLength(1);
  });

  it('sees a mode change that it waited for', async () => {
    const id = await newProgram(M0);
    const [mode, connection] = await inOrder(() => patch(id, { privacy_mode: 'M1' }), () => connect(id));
    expect(mode.status).toBe(200);
    expect(connection).toMatchObject({ status: 409, body: { error: { code: LOCKED } } });
    expect(await stored(id)).toEqual(M1);
    expect(await connectionsOf(id)).toEqual([]);
  });

  // An edit locks the connection and then its program. The foreign key check of a delete goes the other way.
  it('can be edited while somebody tries to delete its program', async () => {
    const id = await newProgram(M0);
    const connectionId = await bind(id, MINORS);
    const { pending } = await withTenantTx(harness.db, ORG, async (trx) => {
      await lockConnection(trx, ORG, connectionId);
      const removal = call(createProgramHandlers(harness.deps).item.DELETE, { id, caller: { tenant: 'hive', role: 'owner' } });
      await blocked(1);
      await sql`set local lock_timeout = '500ms'`.execute(trx); // shorter than deadlock_timeout
      await assertProgramFit(trx, ORG, { programId: id, manifest: MINORS, deliveryWebhook: undefined });
      return { pending: removal };
    });
    expect(await pending).toMatchObject({ status: 409, body: { error: { code: 'in_use' } } });
  });
});

describe('changing the slug and opening the review window', () => {
  const slugOf = async (id: string) => (await harness.sql(ORG, 'select slug from program where id = $1', [id]))[0]?.slug;
  const REFUSED = 'slug_change_with_review_window';

  it('is refused in one request, and nothing of it is stored', async () => {
    const id = await newProgram(M0);
    await expectRefused(id, M0, await patch(id, { slug: `q-${id}`, review_window_active: true }), 422, REFUSED);
    await expectRefused(id, M0, await patch(id, { slug: `q-${id}`, review_window_active: true, privacy_mode: 'M1', name: 'Renamed' }), 422, REFUSED);
    expect(await slugOf(id)).toBe(`p-${id}`);
  });

  it('works in two requests, in either order', async () => {
    const [first, second] = [await newProgram(M0), await newProgram(M0)];
    for (const body of [{ slug: `q-${first}` }, { review_window_active: true }]) expect((await patch(first, body)).status).toBe(200);
    for (const body of [{ review_window_active: true }, { slug: `q-${second}` }]) expect((await patch(second, body)).status).toBe(200);
    for (const id of [first, second]) expect([await slugOf(id), await stored(id)]).toEqual([`q-${id}`, { ...M0, review_window_active: true }]);
  });

  it('is only about a slug that changes and a window that opens', async () => {
    const id = await newProgram(M0);
    expect((await patch(id, { slug: `p-${id}`, review_window_active: true })).status).toBe(200);
    expect((await patch(id, { slug: `q-${id}`, review_window_active: true })).status).toBe(200);
    expect((await patch(id, { slug: `r-${id}`, review_window_active: false })).status).toBe(200);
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
