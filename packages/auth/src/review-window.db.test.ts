import { type AuthGuardPort, AuthGuardError, type Role } from '@waggle/contracts';
import { inTenant, pgFailure, type SeededTenant, seedSharedHost, seedTenant } from '@waggle/db/testing/seed';
import type pg from 'pg';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createAuthGuardPort } from './guard';
import { type AuthHarness, createAuthHarness, type RoleSpec } from './testing/harness';

// V3 §5.2 against the real app_web role (NOBYPASSRLS) through a pool of one connection.

let h: AuthHarness;
let guard: AuthGuardPort;
let userId: string;
beforeAll(async () => {
  h = await createAuthHarness(inject('templateDatabase'));
  guard = createAuthGuardPort(h);
  const { rows } = await h.migrator.query(`select rolsuper, rolbypassrls from pg_roles where rolname = 'app_web'`);
  expect(rows).toEqual([{ rolsuper: false, rolbypassrls: false }]);
});
afterAll(() => h?.close());
beforeEach(async () => {
  await h.setReviewWindow(h.a, false);
  userId = await h.createUser();
});

async function outcome(attempt: Promise<void>): Promise<string> {
  try {
    await attempt;
    return 'allowed';
  } catch (error) {
    if (!(error instanceof AuthGuardError)) throw error;
    return `${error.status} ${error.code}`;
  }
}
const pii = (requireExport = false) => outcome(guard.assertOutreachAllowed({ userId, orgId: h.a.orgId, programId: h.a.programId, requireExport }));

/** Returns a wait for the backend of `client` to queue for a lock, so that a race is decided by that lock and not by luck. */
async function waitUntilBlocked(client: pg.Client, locktype: 'advisory' | null = null): Promise<(observer: pg.Client) => Promise<void>> {
  const { rows } = await client.query<{ pid: number }>('select pg_backend_pid() as pid');
  return async (observer) => {
    for (let i = 0; i < 200; i += 1) {
      const state = await observer.query('select 1 from pg_locks where pid = $1 and not granted and ($2::text is null or locktype = $2)', [rows[0]?.pid, locktype]);
      if (state.rowCount) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('the second transaction did not wait for a lock');
  };
}

const outreach: RoleSpec = 'outreach';
const exporter: RoleSpec = { role: 'outreach', canExport: true };
const DENIED = '403 forbidden';
const LOCKED = '403 review_window_active';

/** [description, roles, read or remind while closed, export while closed]. Open is LOCKED for every row. */
const TABLE: [string, { member?: RoleSpec; grant?: RoleSpec }, string, string][] = [
  ['owner only', { member: 'owner' }, DENIED, DENIED],
  ['admin only', { member: 'admin' }, DENIED, DENIED],
  ['owner in both places', { member: 'owner', grant: 'admin' }, DENIED, DENIED],
  ['owner with an export flag but no outreach', { member: { role: 'owner', canExport: true } }, DENIED, DENIED],
  ['owner + outreach', { member: 'owner', grant: outreach }, 'allowed', DENIED],
  ['admin + outreach with export', { member: 'admin', grant: exporter }, 'allowed', 'allowed'],
  ['owner with an export flag + outreach without one', { member: { role: 'owner', canExport: true }, grant: outreach }, 'allowed', DENIED],
  ['outreach only, as member', { member: outreach }, 'allowed', DENIED],
  ['outreach only, as grant', { grant: exporter }, 'allowed', 'allowed'],
  ['reviewer only', { member: 'reviewer' }, DENIED, DENIED],
  ['admin + reviewer', { member: 'admin', grant: 'reviewer' }, DENIED, DENIED],
  ['marketer', { member: 'marketer' }, DENIED, DENIED],
  ['analyst', { member: 'analyst' }, DENIED, DENIED],
  ['volunteer', { member: 'volunteer' }, DENIED, DENIED],
  ['partner', { grant: 'partner' }, DENIED, DENIED],
];

describe('/incomplete access truth table', () => {
  it.each(TABLE)('%s', async (_name, roles, read, exported) => {
    await h.setRoles(h.a, userId, roles);
    expect([await pii(), await pii(true)]).toEqual([read, exported]);
    await h.setReviewWindow(h.a, true);
    expect([await pii(), await pii(true)]).toEqual([LOCKED, LOCKED]);
  });

  it.each([
    ['outreach member + reviewer grant', { member: exporter, grant: 'reviewer' as const }],
    ['reviewer member + outreach grant', { member: 'reviewer' as const, grant: exporter }],
  ])('%s: denied while closed, and the window cannot open until it is resolved', async (_name, roles) => {
    await h.setRoles(h.a, userId, roles);
    expect([await pii(), await pii(true)]).toEqual([DENIED, DENIED]);
    expect(await pgFailure(h.setReviewWindow(h.a, true))).toEqual({ code: '23514', constraint: 'enforce_review_window_mutex' });
    await h.setRoles(h.a, userId, { member: 'reviewer' });
    await h.setReviewWindow(h.a, true);
    expect(await pii()).toBe(LOCKED);
  });

  it('blocks the second half of a conflict while the window is open, and always a reviewer with export', async () => {
    await h.setReviewWindow(h.a, true);
    const blocked = { code: '23514', constraint: 'enforce_review_window_mutex' };
    expect(await pgFailure(h.setRoles(h.a, userId, { member: 'outreach', grant: 'reviewer' }))).toEqual(blocked);
    expect(await pgFailure(h.setRoles(h.a, userId, { member: 'reviewer', grant: 'outreach' }))).toEqual(blocked);
    expect(await pgFailure(h.setRoles(h.a, userId, { member: 'reviewer', grant: { role: 'marketer', canExport: true } }))).toEqual(blocked);
    await h.setReviewWindow(h.a, false);
    expect(await pgFailure(h.setRoles(h.a, userId, { member: { role: 'reviewer', canExport: true } }))).toEqual({ code: '23514', constraint: 'membership_reviewer_no_export' });
    expect(await pgFailure(h.setRoles(h.a, userId, { grant: { role: 'reviewer', canExport: true } }))).toEqual({ code: '23514', constraint: 'program_role_grant_reviewer_no_export' });
  });

  it('does not carry a role into another tenant or program', async () => {
    await h.setRoles(h.a, userId, { member: exporter });
    const elsewhere = { userId, orgId: h.b.orgId, programId: h.b.programId };
    expect(await outcome(guard.assertOutreachAllowed(elsewhere))).toBe(DENIED);
    expect(await outcome(guard.assertOutreachAllowed({ ...elsewhere, orgId: h.a.orgId }))).toBe(DENIED);
    expect(await outcome(guard.assertOutreachAllowed({ ...elsewhere, orgId: 'not-a-uuid' }))).toBe(DENIED);
    expect(await outcome(guard.assertOutreachAllowed({ ...elsewhere, orgId: uuidv7() }))).toBe(DENIED);
  });

  const mine = async () => (await h.auditOf(h.a)).filter((row) => row.actor_user_id === userId);

  it('records every denial without personal data', async () => {
    await h.setRoles(h.a, userId, { member: 'owner' });
    await pii(true);
    expect(await mine()).toEqual([
      { action: 'incomplete.access_denied', actor_user_id: userId, target_type: 'program', target_id: h.a.programId, reason: 'no_outreach_role', metadata_json: { export: true } },
    ]);
  });

  it('records the 30th denial of a minute but not the 31st, and denies both', async () => {
    await h.setRoles(h.a, userId, { member: 'owner' });
    const bucket = `audit-denial:${userId}`;
    // This window and the next both start at 29, so the test holds even when it crosses a minute.
    await inTenant(h.migrator, h.a.orgId, () => h.migrator.query(
      `insert into rate_limit_bucket (org_id, bucket_key, window_start, count, expires_at)
       select $1, $2, date_trunc('minute', now()) + n * interval '1 minute', 29, now() + interval '5 minutes' from generate_series(0, 1) n`, [h.a.orgId, bucket]));
    for (let i = 0; i < 5; i += 1) expect(await pii()).toBe(DENIED);
    const { rows: used } = await inTenant(h.migrator, h.a.orgId, () =>
      h.migrator.query<{ count: number }>('select count from rate_limit_bucket where bucket_key = $1 and count <> 29', [bucket]));
    expect(used).toEqual(used.length === 2 ? [{ count: 30 }, { count: 30 }] : [{ count: 30 }]);
    expect(await mine()).toHaveLength(used.length); // one entry per window: the single place that was left
  });
});

describe('requireRole', () => {
  const check = (roles: Role[], ctx: { orgId?: string; programId?: string } = {}) => outcome(guard.requireRole({ userId, orgId: h.a.orgId, ...ctx }, roles));

  it('unites membership and program grant, and only for that program', async () => {
    await h.setRoles(h.a, userId, { member: 'analyst', grant: 'admin' });
    expect(await check(['analyst'])).toBe('allowed');
    expect(await check(['admin'])).toBe(DENIED);
    expect(await check(['admin'], { programId: h.a.programId })).toBe('allowed');
    expect(await check(['analyst'], { programId: h.a.programId })).toBe('allowed');
    expect(await check(['analyst'], { programId: h.b.programId })).toBe(DENIED);
    expect(await check(['analyst'], { orgId: h.b.orgId })).toBe(DENIED);
    expect(await check([])).toBe(DENIED);
  });

  it('records role.denied and denies in a suspended organization', async () => {
    await h.setRoles(h.b, userId, { member: 'owner' });
    expect(await check(['owner'], { orgId: h.b.orgId })).toBe('allowed');
    const setStatus = (status: string) => inTenant(h.migrator, h.b.orgId, () => h.migrator.query('update organization set status = $1', [status]));
    await setStatus('suspended');
    expect(await check(['owner'], { orgId: h.b.orgId })).toBe(DENIED);
    await setStatus('active');
    expect((await h.auditOf(h.b)).at(-1)).toMatchObject({ action: 'role.denied', actor_user_id: userId, reason: 'insufficient_role', metadata_json: { required_roles: ['owner'] } });
  });
});

describe('denials of someone without a role in the organization', () => {
  /** What the user left behind in the tables of one tenant. */
  const traces = (tenant: SeededTenant) => inTenant(h.migrator, tenant.orgId, async () => {
    const { rows: [counts] } = await h.migrator.query<{ audit: number; limits: number }>(
      `select (select count(*)::int from audit_log where actor_user_id = $1) as audit,
              (select count(*)::int from rate_limit_bucket where bucket_key = $2) as limits`, [userId, `audit-denial:${userId}`]);
    return counts;
  });
  const role = (ctx: { programId?: string } = {}) => outcome(guard.requireRole({ userId, orgId: h.a.orgId, ...ctx }, ['owner']));

  it('leave no trace in its tables, not even for a member of another tenant', async () => {
    const attempts = [() => role(), () => role({ programId: h.a.programId }), () => role({ programId: h.b.programId }), () => pii(), () => pii(true)];
    for (const roles of [{}, { member: 'owner' as const, grant: exporter }]) {
      await h.setRoles(h.b, userId, roles);
      for (const attempt of attempts) expect(await attempt()).toBe(DENIED);
      expect(await traces(h.a)).toEqual({ audit: 0, limits: 0 });
    }
  });

  it('are refused in the same words as an organization that does not exist', async () => {
    const refusal = (orgId: string) => guard.requireRole({ userId, orgId }, ['owner']).then(() => null, (error: AuthGuardError) => [error.status, error.code, error.message]);
    expect(await refusal(h.a.orgId)).toEqual([403, 'forbidden', expect.any(String)]);
    expect(await refusal(h.a.orgId)).toEqual(await refusal(uuidv7()));
  });

  it('are recorded for a grant on one program, on the organization and on its other programs', async () => {
    const sibling = uuidv7();
    await inTenant(h.migrator, h.a.orgId, () => h.migrator.query(
      `insert into program (org_id, id, slug, name, timezone, currency, audience_age_policy) values ($1, $2, $3, 'Sibling', 'UTC', 'USD', 'adult_18_plus')`,
      [h.a.orgId, sibling, `p-${sibling}`]));
    await h.setRoles(h.a, userId, { grant: 'analyst' });
    expect(await role()).toBe(DENIED);
    expect(await role({ programId: sibling })).toBe(DENIED);
    expect(await outcome(guard.assertOutreachAllowed({ userId, orgId: h.a.orgId, programId: sibling }))).toBe(DENIED);
    const entries = (await h.auditOf(h.a)).filter((row) => row.actor_user_id === userId).map((row) => [row.action, row.target_type, row.target_id, row.reason]);
    expect(entries).toEqual([
      ['role.denied', 'organization', h.a.orgId, 'insufficient_role'],
      ['role.denied', 'program', sibling, 'insufficient_role'],
      ['incomplete.access_denied', 'program', sibling, 'no_role'],
    ]);
    expect((await traces(h.a))?.limits).toBeGreaterThan(0);
  });

  it('are recorded for a program grant in a suspended organization', async () => {
    await h.setRoles(h.b, userId, { grant: 'admin' });
    const setStatus = (status: string) => inTenant(h.migrator, h.b.orgId, () => h.migrator.query('update organization set status = $1', [status]));
    await setStatus('suspended');
    try {
      expect(await outcome(guard.requireRole({ userId, orgId: h.b.orgId }, ['admin']))).toBe(DENIED);
    } finally {
      await setStatus('active');
    }
    expect(await traces(h.b)).toEqual({ audit: 1, limits: 1 });
  });
});

describe('0010 mutex hardening', () => {
  let one: pg.Client;
  let two: pg.Client;
  beforeAll(async () => { [one, two] = await Promise.all([h.connectAsWeb(), h.connectAsWeb()]); });
  afterAll(() => Promise.all([one?.end(), two?.end()]));

  const begin = async (client: pg.Client, isolation = 'read committed') => {
    await client.query(`begin isolation level ${isolation}`);
    await client.query(`select set_config('app.org_id', $1, true)`, [h.a.orgId]);
  };
  const member = (client: pg.Client, role: string) =>
    client.query('insert into membership (org_id, user_id, role) values ($1, $2, $3) on conflict (org_id, user_id) do update set role = excluded.role', [h.a.orgId, userId, role]);
  const grant = (client: pg.Client, programId: string, role: string) =>
    client.query('insert into program_role_grant (org_id, program_id, user_id, role) values ($1, $2, $3, $4)', [h.a.orgId, programId, userId, role]);
  const addProgram = (client: pg.Client, id: string, open: boolean) =>
    client.query(
      `insert into program (org_id, id, slug, name, timezone, currency, audience_age_policy, review_window_active)
       values ($1, $2, $3, 'New', 'UTC', 'USD', 'adult_18_plus', $4)`, [h.a.orgId, id, `p-${id}`, open]);
  const blocked = { code: '23514', constraint: 'enforce_review_window_mutex' };

  it('closes the race with a program the other transaction cannot see yet', async () => {
    await h.setRoles(h.a, userId, { member: 'marketer' });
    const programId = uuidv7();
    await begin(one);
    await addProgram(one, programId, true);
    await grant(one, programId, 'reviewer');
    await begin(two);
    const untilBlocked = await waitUntilBlocked(two, 'advisory');
    const second = pgFailure(member(two, 'outreach'));
    await untilBlocked(one);
    await one.query('commit');
    expect(await second).toEqual(blocked);
    await two.query('rollback');
  });

  it('decides a grant racing the opening of the window, whichever comes first', async () => {
    const open = (client: pg.Client) => client.query('update program set review_window_active = true where id = $1', [h.a.programId]);
    for (const windowFirst of [true, false]) {
      await h.setReviewWindow(h.a, false);
      await h.setRoles(h.a, userId, { member: 'reviewer' });
      const steps = [open, (client: pg.Client) => grant(client, h.a.programId, 'outreach')];
      const [first, second] = windowFirst ? steps : steps.reverse();
      await begin(one);
      await first?.(one);
      await begin(two);
      const untilBlocked = await waitUntilBlocked(two, 'advisory');
      const result = pgFailure(second?.(two) as Promise<unknown>);
      await untilBlocked(one);
      await one.query('commit');
      expect(await result).toEqual(blocked);
      await two.query('rollback');
    }
  });

  it('never deadlocks when many grants, membership changes and window flips collide', async () => {
    const clients = [one, two, await h.connectAsWeb(), await h.connectAsWeb()];
    const users = [await h.createUser(), await h.createUser(), await h.createUser(), await h.createUser()];
    const codes = new Set<string | undefined>();
    await Promise.all(clients.map(async (client, c) => {
      for (let i = 0; i < 25; i += 1) {
        await begin(client);
        const failure = await pgFailure((async () => {
          if (c === 0) await client.query('update program set review_window_active = not review_window_active where id = $1', [h.a.programId]);
          else if (c === 1) {
            await client.query('insert into membership (org_id, user_id, role) values ($1, $2, $3) on conflict (org_id, user_id) do update set role = excluded.role', [h.a.orgId, users[i % 4], i % 2 ? 'outreach' : 'reviewer']);
          } else {
            await client.query(
              'insert into program_role_grant (org_id, program_id, user_id, role) values ($1, $2, $3, $4) on conflict (org_id, program_id, user_id) do update set role = excluded.role',
              [h.a.orgId, h.a.programId, users[(i + c) % 4], i % 2 ? 'reviewer' : 'outreach']);
          }
        })());
        codes.add(failure.code);
        await client.query(failure.code ? 'rollback' : 'commit');
      }
    }));
    await Promise.all(clients.slice(2).map((client) => client.end()));
    // Either it worked or the rule refused it; 40P01 (deadlock) and anything else would show up here.
    expect([...codes].filter((code) => code !== undefined && code !== '23514')).toEqual([]);
    const { rows } = await inTenant(h.migrator, h.a.orgId, () => h.migrator.query(`
      select 1 from membership m join program_role_grant g using (org_id, user_id) join program p on p.org_id = g.org_id and p.id = g.program_id
      where p.review_window_active and ((m.role = 'reviewer' and g.role = 'outreach') or (m.role = 'outreach' and g.role = 'reviewer'))`));
    expect(rows).toEqual([]);
  });

  it.each(['repeatable read', 'serializable'])('refuses role and window changes under %s', async (isolation) => {
    const refused = { code: '23514', constraint: 'enforce_review_window_mutex_isolation' };
    await h.setRoles(h.a, userId, {});
    const attempts = [
      () => member(one, 'analyst'),
      () => grant(one, h.a.programId, 'analyst'),
      () => one.query('update program set review_window_active = true where id = $1', [h.a.programId]),
    ];
    for (const attempt of attempts) {
      await begin(one, isolation);
      expect(await pgFailure(attempt())).toEqual(refused);
      await one.query('rollback');
    }
  });

  it('fires after the program update, holds no program row lock and stays SECURITY INVOKER', async () => {
    const { rows } = await h.migrator.query(`
      select pg_get_triggerdef(t.oid) as definition, p.prosecdef, p.proconfig, p.prosrc ~* 'for update' as locks_rows
      from pg_trigger t join pg_proc p on p.oid = t.tgfoid
      where t.tgname = 'enforce_review_window_mutex' and t.tgrelid = 'program'::regclass`);
    expect(rows).toEqual([{ definition: expect.stringContaining('AFTER UPDATE ON public.program'), prosecdef: false, proconfig: ['search_path=public, pg_temp'], locks_rows: false }]);
  });
});

describe('0010 published_form', () => {
  const publish = (value: unknown) =>
    pgFailure(inTenant(h.migrator, h.b.orgId, async () => {
      // The connection guard of 0002 looks at the same rows, so the placement is re-published in the same transaction.
      await h.migrator.query(`update connection set capability_manifest_json = jsonb_build_object('supports_arrival_logging', $1::jsonb)`, [JSON.stringify(value)]);
      await h.migrator.query(`update placement_ref set published_form = 'direct'`);
    }));

  it.each(['maybe', 'true', 1, null, {}, ['true']])('treats the malformed capability %j as absent instead of failing with 22P02', async (value) => {
    expect(await publish(value)).toEqual({ code: '23514', constraint: 'placement_ref_published_form' });
  });

  it('accepts the JSON literal true', async () => {
    expect(await publish(true)).toEqual({ code: undefined, constraint: undefined });
  });

  it('judges an insert on a program whose only connection is malformed', async () => {
    const programId = uuidv7();
    const bucketId = uuidv7();
    const failure = await pgFailure(inTenant(h.migrator, h.b.orgId, async () => {
      await h.migrator.query(`insert into program (org_id, id, slug, name, timezone, currency, audience_age_policy) values ($1, $2, 'other', 'Other', 'UTC', 'USD', 'adult_18_plus')`, [h.b.orgId, programId]);
      await h.migrator.query(`insert into source_bucket (org_id, id, program_id, key, name, channel_group) values ($1, $2, $3, 'k', 'K', 'Content')`, [h.b.orgId, bucketId, programId]);
      await h.migrator.query(`insert into connection (org_id, id, program_id, connector_type, display_name, capability_manifest_json, status) values ($1, $2, $3, 'webhook-generic', 'C', '{"supports_arrival_logging":"yes please"}', 'active')`, [h.b.orgId, uuidv7(), programId]);
      await h.migrator.query(
        `insert into placement_ref (org_id, id, program_id, source_bucket_id, ref_code, label, is_universal_default, published_form, destination_id) values ($1, $2, $3, $4, 'BBBBBB2', 'D', true, 'direct', $5)`,
        [h.b.orgId, uuidv7(), programId, bucketId, h.b.destinationId]);
    }));
    expect(failure).toEqual({ code: '23514', constraint: 'placement_ref_published_form' });
  });
});

describe('0011 organization.slug', () => {
  let one: pg.Client;
  let two: pg.Client;
  let hostId: string;
  beforeAll(async () => {
    [one, two] = await Promise.all([h.connectAsWeb(), h.connectAsWeb()]);
    hostId = await seedSharedHost(h.migrator, 'go.example.invalid');
  });
  afterAll(() => Promise.all([one?.end(), two?.end()]));

  const begin = async (client: pg.Client, tenant: SeededTenant, isolation = 'read committed') => {
    await client.query(`begin isolation level ${isolation}`);
    await client.query(`select set_config('app.org_id', $1, true)`, [tenant.orgId]);
  };
  const rename = (client: pg.Client, slug: string) => client.query('update organization set slug = $1', [slug]);
  const bind = (client: pg.Client, tenant: SeededTenant, code: string, { kind = 'alias', host = hostId, status = 'active' } = {}) =>
    client.query(
      `insert into short_binding (id, host_id, code, code_kind, org_id, placement_ref_id, status, schedule_json) values ($1, $2, $3, $4, $5, $6, $7, '{}')`,
      [uuidv7(), host, code, kind, tenant.orgId, tenant.placementId, status]);
  const slugOf = async (tenant: SeededTenant) =>
    (await inTenant(h.migrator, tenant.orgId, () => h.migrator.query<{ slug: string }>('select slug from organization'))).rows[0]?.slug;
  const immutable = { code: '23514', constraint: 'organization_slug_immutable' };
  const fine = { code: undefined, constraint: undefined };

  it('can change until an alias on a shared host carries it, even a retired one', async () => {
    const tenant = await seedTenant(h.migrator, 'slug-a', 'CCCCCC1');
    const attempt = (slug: string) => pgFailure(inTenant(one, tenant.orgId, () => rename(one, slug)));
    expect(await attempt('slug-a2')).toEqual(fine);
    await inTenant(one, tenant.orgId, () => bind(one, tenant, 'slug-a2/spring', { status: 'retired' }));
    expect(await attempt('slug-a3')).toEqual(immutable);
    expect(await attempt('slug-a2')).toEqual(fine); // no change, no objection
  });

  it('is not held by canonical codes or by aliases on a dedicated host', async () => {
    const tenant = await seedTenant(h.migrator, 'slug-b', 'CCCCCC2');
    const dedicated = uuidv7();
    await inTenant(one, tenant.orgId, async () => {
      await one.query(`insert into host (id, org_id, hostname, is_shared, status) values ($1, $2, 'links.example.invalid', false, 'active')`, [dedicated, tenant.orgId]);
      await bind(one, tenant, 'CCCCCC2', { kind: 'canonical' });
      await bind(one, tenant, 'spring', { host: dedicated });
    });
    expect(await pgFailure(inTenant(one, tenant.orgId, () => rename(one, 'slug-b2')))).toEqual(fine);
  });

  it('waits for an uncommitted alias, and does not deadlock with what that transaction writes next', async () => {
    const tenant = await seedTenant(h.migrator, 'slug-c', 'CCCCCC3');
    await begin(one, tenant);
    await bind(one, tenant, 'slug-c/spring');
    await begin(two, tenant);
    const untilBlocked = await waitUntilBlocked(two);
    const renamed = pgFailure(rename(two, 'slug-c2'));
    await untilBlocked(one);
    // The foreign key to organization needs the very row the rename is after.
    await one.query(`insert into audit_log (org_id, id, actor_type, action, target_type, target_id) values ($1, $2, 'system', 'link.retired', 'placement_ref', 'x')`, [tenant.orgId, uuidv7()]);
    await one.query('commit');
    expect(await renamed).toEqual(immutable);
    await two.query('rollback');
    expect(await slugOf(tenant)).toBe('slug-c');
  });

  it('makes a new alias wait for an uncommitted rename, and then judges it by the new slug', async () => {
    const tenant = await seedTenant(h.migrator, 'slug-d', 'CCCCCC4');
    for (const [slug, code, expected] of [
      ['slug-d2', 'slug-d/spring', { code: '23514', constraint: 'short_binding_shared_alias_prefix' }],
      ['slug-d3', 'slug-d3/spring', fine],
    ] as const) {
      await begin(one, tenant);
      await rename(one, slug);
      await begin(two, tenant);
      const untilBlocked = await waitUntilBlocked(two);
      const bound = pgFailure(bind(two, tenant, code));
      await untilBlocked(one);
      await one.query('commit');
      expect(await bound).toEqual(expected);
      await two.query(expected === fine ? 'commit' : 'rollback');
    }
  });

  it.each(['repeatable read', 'serializable'])('never decides on a stale snapshot under %s', async (isolation) => {
    const tenant = await seedTenant(h.migrator, `slug-${isolation.slice(0, 6)}`, isolation === 'serializable' ? 'CCCCCC5' : 'CCCCCC6');
    await begin(one, tenant, isolation);
    expect(await pgFailure(rename(one, 'slug-x'))).toEqual({ code: '23514', constraint: 'organization_slug_isolation' });
    await one.query('rollback');

    await begin(one, tenant, isolation);
    await one.query('select 1 from short_binding'); // takes the snapshot
    await inTenant(two, tenant.orgId, () => rename(two, `${tenant.slug}-2`));
    expect((await pgFailure(bind(one, tenant, `${tenant.slug}/spring`))).code).toBe('40001');
    await one.query('rollback');
  });

  it('holds up no other tenant, and aliases do not hold up each other', async () => {
    const [renaming, publishing] = [await seedTenant(h.migrator, 'slug-e', 'CCCCCC7'), await seedTenant(h.migrator, 'slug-f', 'CCCCCC8')];
    const third = await h.connectAsWeb();
    try {
      await begin(one, renaming);
      await rename(one, 'slug-e2');
      for (const [client, code] of [[two, 'slug-f/spring'], [third, 'slug-f/autumn']] as const) {
        await begin(client, publishing);
        await client.query(`set local lock_timeout = '2s'`);
        expect(await pgFailure(bind(client, publishing, code))).toEqual(fine);
      }
      for (const client of [third, two, one]) await client.query('commit');
    } finally {
      await third.end();
    }
  });
});
