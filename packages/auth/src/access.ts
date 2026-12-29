import type { Role } from '@waggle/contracts';
import type { TenantTx } from '@waggle/db';

export interface RoleRow {
  role: Role;
  can_export_contacts: boolean;
}

export interface ProgramAccess {
  /** Null when the organization does not exist. */
  orgStatus: 'active' | 'suspended' | null;
  /** Null when no program was asked for or it does not belong to the organization. */
  program: { reviewWindowActive: boolean } | null;
  /** membership plus, when a program was asked for, its program_role_grant (V3 §5.2). */
  rows: RoleRow[];
}

/** Everything an access decision needs, read in the caller's transaction. */
export async function loadAccess(trx: TenantTx, orgId: string, userId: string, programId?: string): Promise<ProgramAccess> {
  const organization = await trx.selectFrom('organization').select('status').where('id', '=', orgId).executeTakeFirst();
  const program =
    programId === undefined
      ? undefined
      : await trx.selectFrom('program').select('review_window_active').where('org_id', '=', orgId).where('id', '=', programId).executeTakeFirst();
  const rows: RoleRow[] = await trx
    .selectFrom('membership')
    .select(['role', 'can_export_contacts'])
    .where('org_id', '=', orgId)
    .where('user_id', '=', userId)
    .execute();
  if (program && programId !== undefined) {
    rows.push(
      ...(await trx
        .selectFrom('program_role_grant')
        .select(['role', 'can_export_contacts'])
        .where('org_id', '=', orgId)
        .where('program_id', '=', programId)
        .where('user_id', '=', userId)
        .execute()),
    );
  }
  return {
    orgStatus: organization?.status ?? null,
    program: program ? { reviewWindowActive: program.review_window_active } : null,
    rows,
  };
}

/** Whether the user holds a role on any program of the organization, not only on the one an access check names. */
export async function hasProgramGrant(trx: TenantTx, orgId: string, userId: string): Promise<boolean> {
  const grant = await trx
    .selectFrom('program_role_grant').select('user_id').where('org_id', '=', orgId).where('user_id', '=', userId).limit(1).executeTakeFirst();
  return grant !== undefined;
}

export type OutreachDenial =
  | 'not_available'
  | 'no_role'
  | 'review_window_active'
  | 'role_conflict'
  | 'no_outreach_role'
  | 'export_not_granted';

/**
 * The /incomplete column of the V3 §5.2 truth table. Null means allowed.
 *
 * owner and admin appear nowhere on purpose: neither implies outreach in any state.
 */
export function outreachDenial(access: ProgramAccess, requireExport: boolean): OutreachDenial | null {
  if (access.orgStatus !== 'active' || !access.program) return 'not_available';
  // Someone without any role learns nothing about the state of the review window.
  if (access.rows.length === 0) return 'no_role';
  if (access.program.reviewWindowActive) return 'review_window_active';
  const outreach = access.rows.filter((row) => row.role === 'outreach');
  if (outreach.length > 0 && access.rows.some((row) => row.role === 'reviewer')) return 'role_conflict';
  if (outreach.length === 0) return 'no_outreach_role';
  // Only the flag on an outreach row counts; the same flag next to another role grants nothing.
  if (requireExport && !outreach.some((row) => row.can_export_contacts)) return 'export_not_granted';
  return null;
}
