import { assignRole, listRoleAssignments, recordAudit, removeRole, ROLE_ADMINS } from '@waggle/auth';
import { RoleAssignmentSchema } from '@waggle/contracts/dtos';
import { RoleSchema } from '@waggle/contracts/enums';
import { UuidSchema } from '@waggle/contracts/primitives';
import { withTenantTx } from '@waggle/db';
import { z } from 'zod';
import { isReviewWindowConflict, type OrgCall, type OrgRouteDeps, parseId, readJson, respond } from './_lib/org-request';

export const RoleListSchema = z.strictObject({ items: z.array(RoleAssignmentSchema) });
export const RoleChangeSchema = z.strictObject({
  assignment: RoleAssignmentSchema,
  /** The user now holds reviewer and outreach on one program, which blocks opening its review window. */
  warning: z.literal('reviewer_outreach_conflict').nullable(),
});

const AssignBodySchema = z
  .strictObject({
    user_id: UuidSchema.toLowerCase(),
    program_id: UuidSchema.toLowerCase().nullable().default(null),
    role: RoleSchema,
    can_export_contacts: z.boolean().default(false),
  })
  // The flag is honored on an outreach row only (V3 §5.2); elsewhere it would promise access nobody gets.
  .refine((body) => !body.can_export_contacts || body.role === 'outreach');

export async function getRoles({ query, orgId, userId }: OrgCall<unknown>, { db, authGuard }: OrgRouteDeps): Promise<Response> {
  const programId = optionalId(query.get('program_id'));
  await authGuard.requireRole({ userId, orgId, programId }, ROLE_ADMINS);
  return respond(RoleListSchema, { items: await withTenantTx(db, orgId, (trx) => listRoleAssignments(trx, orgId, programId)) });
}

export async function postRole({ req, orgId, userId, assertFreshSignIn }: OrgCall<unknown>, { db, authGuard }: OrgRouteDeps): Promise<Response> {
  assertFreshSignIn();
  const body = await readJson(req, AssignBodySchema);
  const programId = body.program_id ?? undefined;
  await authGuard.requireRole({ userId, orgId, programId }, ROLE_ADMINS);
  try {
    const { assignment, conflict } = await withTenantTx(db, orgId, (trx) => assignRole(trx, orgId, userId, body));
    return respond(RoleChangeSchema, { assignment, warning: conflict ? 'reviewer_outreach_conflict' : null });
  } catch (error) {
    // The refused transaction is gone, so the attempt is recorded in its own.
    if (isReviewWindowConflict(error)) {
      await withTenantTx(db, orgId, (trx) =>
        recordAudit(trx, {
          orgId, actor: { type: 'user', userId }, action: 'role.denied', targetType: programId ? 'program_role_grant' : 'membership',
          targetId: body.user_id, reason: 'review_window_conflict', metadata: { role: body.role, program_id: body.program_id },
        }));
    }
    throw error;
  }
}

export async function deleteRole(
  { query, params, orgId, userId, assertFreshSignIn }: OrgCall<{ userId: string }>, { db, authGuard }: OrgRouteDeps,
): Promise<Response> {
  assertFreshSignIn();
  const programId = optionalId(query.get('program_id'));
  const target = { user_id: parseId(params.userId), program_id: programId ?? null };
  await authGuard.requireRole({ userId, orgId, programId }, ROLE_ADMINS);
  await withTenantTx(db, orgId, (trx) => removeRole(trx, orgId, userId, target));
  return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
}

const optionalId = (value: string | null): string | undefined => (value === null ? undefined : parseId(value));
