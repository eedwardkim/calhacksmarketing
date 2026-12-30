import { createAuthGuardPort } from '@waggle/auth';
import { syntheticAuthEnv } from '@waggle/auth/testing/harness';
import { createTestSession } from '@waggle/auth/testing/session';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, type Harness, idOf, TENANTS } from '../../api/programs/_shared/testing';
import { navLabelOf, resolvePageAccess } from './page-access';

const ORG = TENANTS.hive.org_id;
const OTHER_ORG = TENANTS.nonHive.org_id;
const PROGRAM = '01940000-0000-7000-8002-000000000001';
const SIBLING = '01940000-0000-7000-8002-000000000002';
const OTHER_PROGRAM = idOf('nonHive', 'program');
const auth = syntheticAuthEnv();

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.close());

async function createUser(): Promise<string> {
  const id = uuidv7();
  await h.sql(ORG, `insert into auth."user" (id, name, email, "emailVerified") values ($1, 'Synthetic User', $2, true)`, [id, `${id}@example.invalid`]);
  return id;
}
const join = (orgId: string, userId: string, role = 'analyst') => h.sql(orgId, 'insert into membership (org_id, user_id, role) values ($1, $2, $3)', [orgId, userId, role]);
const grant = (userId: string, role = 'marketer') =>
  h.sql(ORG, 'insert into program_role_grant (org_id, program_id, user_id, role) values ($1, $2, $3, $4)', [ORG, PROGRAM, userId, role]);

async function access(userId: string | null, { orgId, programId }: { orgId?: string; programId?: string } = {}) {
  const cookie = userId === null ? null : await createTestSession({ db: h.db, env: auth }, userId, new Date());
  const request = new Request('http://localhost/', { headers: cookie === null ? {} : { cookie } });
  return resolvePageAccess({ db: h.db, authGuard: createAuthGuardPort({ db: h.db, env: auth }) }, { request, orgId, programId, density: 'comfortable' });
}

describe('resolvePageAccess', () => {
  it('asks for a sign-in without a session, even for a program that does not exist', async () => {
    expect(await access(null, { programId: PROGRAM })).toEqual({ kind: 'signed_out' });
    expect(await access(null, { programId: 'nonsense' })).toEqual({ kind: 'signed_out' });
  });

  it('finds the only organization of a member and leaves it out of links', async () => {
    const user = await createUser();
    await join(ORG, user);
    const result = await access(user, { programId: PROGRAM });
    expect(result).toMatchObject({ kind: 'ok', context: { orgId: ORG, orgParam: null, program: { id: PROGRAM, incompleteEnabled: true, incompleteLabel: 'Incomplete' }, roles: [{ role: 'analyst' }] } });
    expect(result.kind === 'ok' && result.context.programs.map(({ id }) => id).sort()).toEqual([PROGRAM, SIBLING]);
  });

  it('lets people with several organizations choose', async () => {
    const user = await createUser();
    await join(ORG, user);
    await join(OTHER_ORG, user);
    expect(await access(user)).toMatchObject({ kind: 'choose_organization', organizations: { length: 2 } });
    expect(await access(user, { orgId: OTHER_ORG })).toMatchObject({ kind: 'ok', context: { orgId: OTHER_ORG, orgParam: OTHER_ORG, program: { id: OTHER_PROGRAM, incompleteEnabled: false } } });
  });

  it('shows somebody with a grant that one program only', async () => {
    const user = await createUser();
    await grant(user);
    const result = await access(user, { orgId: ORG, programId: PROGRAM });
    expect(result.kind === 'ok' && result.context.programs.map(({ id }) => id)).toEqual([PROGRAM]);
    expect(await access(user, { orgId: ORG, programId: SIBLING })).toEqual({ kind: 'denied' });
  });

  it.each([
    ['another organization', { orgId: OTHER_ORG, programId: OTHER_PROGRAM }],
    ['a program of another organization', { orgId: ORG, programId: OTHER_PROGRAM }],
    ['a program that does not exist', { orgId: ORG, programId: '01940000-0000-7000-8002-0000000000ff' }],
    ['an organization that is not an id', { orgId: 'nonsense' }],
    ['a program that is not an id', { orgId: ORG, programId: 'nonsense' }],
  ])('gives the same answer for %s', async (_name, target) => {
    const user = await createUser();
    await join(ORG, user);
    expect(await access(user, target)).toEqual({ kind: 'denied' });
  });

  it('counts the connections that may send events for the program, like the ingest does', async () => {
    const user = await createUser();
    await join(ORG, user);
    const incomplete = async (status: string, programId: string | null) => {
      await h.sql(ORG, 'update connection set status = $1, program_id = $2 where id = $3', [status, programId, '01940000-0000-7000-8005-000000000001']);
      const answer = await access(user, { programId: PROGRAM });
      return answer.kind === 'ok' && answer.context.program?.incompleteEnabled;
    };
    try {
      expect(await incomplete('disabled', PROGRAM)).toBe(false);
      expect(await incomplete('pending', PROGRAM)).toBe(false);
      expect(await incomplete('active', '01940000-0000-7000-8002-000000000002')).toBe(false);
      expect(await incomplete('active', null)).toBe(true);
    } finally {
      expect(await incomplete('active', PROGRAM)).toBe(true);
    }
  });
});

describe('navLabelOf', () => {
  it.each([
    [{ incomplete_nav_label: ' Unfinished ' }, 'Unfinished'],
    [{ incomplete_nav_label: '' }, 'Incomplete'],
    [{ incomplete_nav_label: 7 }, 'Incomplete'],
    [{ incomplete_nav_label: 'x'.repeat(41) }, 'Incomplete'],
    [null, 'Incomplete'],
    [[], 'Incomplete'],
  ])('%j', (config, label) => expect(navLabelOf(config)).toBe(label));
});
