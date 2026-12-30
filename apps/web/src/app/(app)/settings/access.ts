import { loadAccess, type RoleRow } from '@waggle/auth/access';
import { type Database, withTenantTx } from '@waggle/db';
import type { Kysely } from 'kysely';
import type { SettingsPermissions } from '../../../components/settings/types';
import { ADMIN_ROLES, READ_ROLES, WRITE_ROLES } from '../../api/programs/_shared/access';
import { hasRole, type PageContext } from '../_lib/page-access';

type Who = Pick<PageContext, 'orgId' | 'userId' | 'roles' | 'programs'>;

/**
 * PageContext.roles mixes the membership with the grant on one program. The routes about the whole
 * organization look at the membership alone, so a program admin must not be offered what they refuse.
 */
export async function loadSettingsPermissions(db: Kysely<Database>, context: Who): Promise<SettingsPermissions> {
  const { membership, administered } = await withTenantTx(db, context.orgId, async (trx) => ({
    membership: (await loadAccess(trx, context.orgId, context.userId)).rows,
    administered: await trx
      .selectFrom('program_role_grant')
      .select('program_id')
      .where('org_id', '=', context.orgId)
      .where('user_id', '=', context.userId)
      .where('role', 'in', ADMIN_ROLES)
      .execute(),
  }));
  return permissionsOf(context, membership, administered.map(({ program_id }) => program_id));
}

export function permissionsOf(context: Pick<Who, 'roles' | 'programs'>, membership: RoleRow[], administered: readonly string[]): SettingsPermissions {
  const organization = { roles: membership };
  const manageOrganization = hasRole(organization, ADMIN_ROLES);
  return {
    manageOrganization,
    listPrograms: hasRole(organization, READ_ROLES),
    readAudit: hasRole(organization, ['owner', 'admin', 'analyst']),
    adminProgramIds: context.programs.map(({ id }) => id).filter((id) => manageOrganization || administered.includes(id)),
    manageProgram: hasRole(context, ADMIN_ROLES),
    editProgram: hasRole(context, WRITE_ROLES),
    grantOwner: hasRole(context, ['owner']),
  };
}
