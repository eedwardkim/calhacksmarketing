import type { Role } from '@waggle/contracts/enums';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, type Harness, idOf, TENANTS } from '../../api/programs/_shared/testing';
import { createProgram } from '../../api/views/testing';
import { type PageProgram, resolvePageAccess } from '../_lib/page-access';
import { loadSettingsPermissions } from './access';

const ORG = TENANTS.hive.org_id;
const FIRST = idOf('hive', 'program');

let harness: Harness;
let second: string;
beforeAll(async () => {
  harness = await createHarness();
  second = (await createProgram(harness)).id;
});
afterAll(() => harness?.close());

/** Signs a new person in with these roles and opens the page for one program, like page.tsx does. */
async function permissionsOf(roles: { member?: Role; grants?: Record<string, Role> }, programId: string) {
  const userId = uuidv7();
  await harness.sql(ORG, `insert into auth."user" (id, name, email, "emailVerified") values ($1, 'Synthetic User', $2, true)`, [userId, `${userId}@example.invalid`]);
  if (roles.member) await harness.sql(ORG, 'insert into membership (org_id, user_id, role) values ($1, $2, $3)', [ORG, userId, roles.member]);
  for (const [program, role] of Object.entries(roles.grants ?? {})) {
    await harness.sql(ORG, 'insert into program_role_grant (org_id, program_id, user_id, role) values ($1, $2, $3, $4)', [ORG, program, userId, role]);
  }
  const access = await resolvePageAccess(
    { db: harness.db, authGuard: { ...harness.deps.authGuard, requireSession: async () => ({ userId, authTimeUnix: 0 }), requireRole: async () => undefined } },
    { request: new Request('https://waggle.example.invalid/settings'), orgId: ORG, programId, density: 'comfortable' },
  );
  if (access.kind !== 'ok') throw new Error(access.kind);
  return { permissions: await loadSettingsPermissions(harness.db, access.context), programs: access.context.programs.map(({ id }: PageProgram) => id) };
}

describe('loadSettingsPermissions', () => {
  it('gives an admin of the organization everything but the owner role', async () => {
    const { permissions, programs } = await permissionsOf({ member: 'admin' }, FIRST);
    expect(programs).toContain(second);
    expect(permissions).toEqual({
      manageOrganization: true, listPrograms: true, readAudit: true, adminProgramIds: programs, manageProgram: true, editProgram: true, grantOwner: false,
    });
  });

  it('gives an admin of one program that program and nothing of the organization', async () => {
    const roles = { grants: { [FIRST]: 'admin', [second]: 'analyst' } } as const;
    expect((await permissionsOf(roles, FIRST)).permissions).toEqual({
      manageOrganization: false, listPrograms: false, readAudit: false, adminProgramIds: [FIRST], manageProgram: true, editProgram: true, grantOwner: false,
    });
    expect((await permissionsOf(roles, second)).permissions).toMatchObject({ adminProgramIds: [FIRST], manageProgram: false, editProgram: false });
  });

  it('does not let a grant on a program open the audit log or the connections', async () => {
    const { permissions } = await permissionsOf({ member: 'marketer', grants: { [FIRST]: 'owner' } }, FIRST);
    expect(permissions).toMatchObject({ manageOrganization: false, readAudit: false, listPrograms: true, manageProgram: true, grantOwner: true });
  });

  it.each([
    ['marketer', { editProgram: true, manageProgram: false, readAudit: false }],
    ['analyst', { editProgram: false, manageProgram: false, readAudit: true }],
    ['outreach', { editProgram: false, manageProgram: false, readAudit: false }],
  ] as const)('gives the organization role %s what the API allows it', async (member, expected) => {
    expect((await permissionsOf({ member }, FIRST)).permissions).toMatchObject({ ...expected, manageOrganization: false, adminProgramIds: [], grantOwner: false });
  });
});
