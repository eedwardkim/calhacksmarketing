import type { Role, RoleAssignment } from '@waggle/contracts';
import type { TenantTx } from '@waggle/db';
import { sql } from 'kysely';
import { loadAccess } from './access';
import { AdminRuleError } from './admin-error';
import { recordAudit } from './audit';

export const ROLE_ADMINS: Role[] = ['owner', 'admin'];

/** With a program, only the grants of that program; without one, every membership and grant. */
export async function listRoleAssignments(trx: TenantTx, orgId: string, programId?: string): Promise<RoleAssignment[]> {
  const grants = trx
    .selectFrom('program_role_grant')
    .select(['user_id', 'program_id', 'role', 'can_export_contacts'])
    .where('org_id', '=', orgId)
    .orderBy('created_at').orderBy('user_id').orderBy('program_id');
  if (programId !== undefined) return grants.where('program_id', '=', programId).execute();
  const memberships = await trx
    .selectFrom('membership')
    .select(['user_id', sql<string | null>`null`.as('program_id'), 'role', 'can_export_contacts'])
    .where('org_id', '=', orgId)
    .orderBy('created_at').orderBy('user_id')
    .execute();
  return [...memberships, ...(await grants.execute())];
}

export interface AssignRoleResult {
  assignment: RoleAssignment;
  /** True when the user now holds reviewer and outreach on one program: allowed only until its review window opens. */
  conflict: boolean;
}

/**
 * Creates or replaces one membership (program_id null) or program_role_grant.
 *
 * The trigger enforce_review_window_mutex has the last word on reviewer/outreach conflicts and raises
 * 23514; the caller reports that. This function must run under READ COMMITTED.
 */
export async function assignRole(trx: TenantTx, orgId: string, actorUserId: string, assignment: RoleAssignment): Promise<AssignRoleResult> {
  const { user_id, program_id, role, can_export_contacts } = assignment;
  const actor = await lockAndLoadActor(trx, orgId, actorUserId, program_id);
  const target = await trx.selectFrom('auth.user').select('deleted_at').where('id', '=', user_id).executeTakeFirst();
  if (!target || target.deleted_at !== null) throw new AdminRuleError('unknown_user');

  const previous = await currentRole(trx, orgId, user_id, program_id);
  await assertOwnerRules(trx, orgId, actor, program_id, previous, role);

  const values = { org_id: orgId, user_id, role, can_export_contacts };
  if (program_id === null) {
    await trx.insertInto('membership').values(values)
      .onConflict((oc) => oc.columns(['org_id', 'user_id']).doUpdateSet({ role, can_export_contacts })).execute();
  } else {
    await trx.insertInto('program_role_grant').values({ ...values, program_id })
      .onConflict((oc) => oc.columns(['org_id', 'program_id', 'user_id']).doUpdateSet({ role, can_export_contacts })).execute();
  }

  const conflict = await hasConflict(trx, orgId, user_id);
  await audit(trx, orgId, actorUserId, assignment, previous, { role, can_export_contacts, reviewer_outreach_conflict: conflict });
  return { assignment, conflict };
}

export async function removeRole(trx: TenantTx, orgId: string, actorUserId: string, target: Pick<RoleAssignment, 'user_id' | 'program_id'>): Promise<void> {
  const { user_id, program_id } = target;
  const actor = await lockAndLoadActor(trx, orgId, actorUserId, program_id);
  const previous = await currentRole(trx, orgId, user_id, program_id);
  if (previous === null) throw new AdminRuleError('not_found');
  await assertOwnerRules(trx, orgId, actor, program_id, previous, null);

  if (program_id === null) {
    await trx.deleteFrom('membership').where('org_id', '=', orgId).where('user_id', '=', user_id).execute();
  } else {
    await trx.deleteFrom('program_role_grant')
      .where('org_id', '=', orgId).where('program_id', '=', program_id).where('user_id', '=', user_id).execute();
  }
  await audit(trx, orgId, actorUserId, target, previous, { role: null });
}

/**
 * Takes the lock of enforce_review_window_mutex before touching any row. Two reasons: the owner count
 * below stays true until commit, and an UPDATE would otherwise lock its row first and the lock second.
 * The actor's roles are read again under it, because they may have been revoked since the route checked.
 */
async function lockAndLoadActor(trx: TenantTx, orgId: string, actorUserId: string, programId: string | null): Promise<Role[]> {
  await sql`select pg_advisory_xact_lock(hashtextextended('review_window_mutex:' || ${orgId}::uuid::text, 0))`.execute(trx);
  const access = await loadAccess(trx, orgId, actorUserId, programId ?? undefined);
  if (programId !== null && access.program === null) throw new AdminRuleError('unknown_program');
  const roles = access.rows.map((row) => row.role);
  if (access.orgStatus !== 'active' || !roles.some((role) => ROLE_ADMINS.includes(role))) throw new AdminRuleError('forbidden');
  return roles;
}

/** An admin may manage everyone except owners, and an organization never loses its last owner. */
async function assertOwnerRules(
  trx: TenantTx, orgId: string, actor: Role[], programId: string | null, previous: Role | null, next: Role | null,
): Promise<void> {
  if ((previous === 'owner' || next === 'owner') && !actor.includes('owner')) throw new AdminRuleError('owner_required');
  if (programId !== null || previous !== 'owner' || next === 'owner') return;
  const { owners } = await trx.selectFrom('membership').select((eb) => eb.fn.countAll<number>().as('owners'))
    .where('org_id', '=', orgId).where('role', '=', 'owner').executeTakeFirstOrThrow();
  if (Number(owners) <= 1) throw new AdminRuleError('last_owner');
}

async function currentRole(trx: TenantTx, orgId: string, userId: string, programId: string | null): Promise<Role | null> {
  const row = programId === null
    ? await trx.selectFrom('membership').select('role').where('org_id', '=', orgId).where('user_id', '=', userId).executeTakeFirst()
    : await trx.selectFrom('program_role_grant').select('role')
        .where('org_id', '=', orgId).where('program_id', '=', programId).where('user_id', '=', userId).executeTakeFirst();
  return row?.role ?? null;
}

async function hasConflict(trx: TenantTx, orgId: string, userId: string): Promise<boolean> {
  const { rows } = await sql<{ conflict: boolean }>`
    select exists (
      select 1 from membership m
      join program_role_grant g on g.org_id = m.org_id and g.user_id = m.user_id
      where m.org_id = ${orgId}::uuid and m.user_id = ${userId}::uuid
        and ((m.role = 'reviewer' and (g.role = 'outreach' or g.can_export_contacts))
          or (g.role = 'reviewer' and (m.role = 'outreach' or m.can_export_contacts)))
    ) as conflict`.execute(trx);
  return rows[0]?.conflict ?? false;
}

function audit(
  trx: TenantTx, orgId: string, actorUserId: string, target: Pick<RoleAssignment, 'user_id' | 'program_id'>, previous: Role | null,
  change: Record<string, string | boolean | null>,
): Promise<void> {
  return recordAudit(trx, {
    orgId, actor: { type: 'user', userId: actorUserId }, action: 'role.changed',
    targetType: target.program_id === null ? 'membership' : 'program_role_grant', targetId: target.user_id,
    metadata: { ...change, previous_role: previous, program_id: target.program_id },
  });
}
