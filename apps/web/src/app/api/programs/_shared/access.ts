import { STEP_UP_MUTATION_MAX_AGE_S } from '@waggle/contracts/constants';
import type { AuditAction, Role } from '@waggle/contracts/enums';
import { AuthGuardError } from '@waggle/contracts/errors';
import { UuidSchema } from '@waggle/contracts/primitives';
import { type TenantTx, withTenantTx } from '@waggle/db';
import { sql } from 'kysely';
import { v7 as uuidv7 } from 'uuid';
import { ApiError } from '../../../../lib/errors';
import { notFound, type RouteDeps } from './http';

export interface Actor {
  userId: string;
  orgId: string;
  authTimeUnix: number;
}

// Reviewer, volunteer and partner get nothing here: sources and rates could bias a blind review, and
// the other two have no use for configuration.
export const READ_ROLES: Role[] = ['owner', 'admin', 'marketer', 'outreach', 'analyst'];
export const WRITE_ROLES: Role[] = ['owner', 'admin', 'marketer'];
export const ADMIN_ROLES: Role[] = ['owner', 'admin'];

const ORG_HEADER = 'x-waggle-org-id';

/**
 * Proves who is asking and picks the organization: the `x-waggle-org-id` header, else `?org_id=`, else
 * the caller's only membership. A named organization is a claim, not a permission. Every route still has
 * to pass requireRole for it before it returns anything.
 */
export async function authenticate(request: Request, deps: RouteDeps): Promise<Actor> {
  const { userId, authTimeUnix } = await deps.authGuard.requireSession(request);
  const named = request.headers.get(ORG_HEADER) ?? new URL(request.url).searchParams.get('org_id');
  if (named !== null) {
    if (!UuidSchema.safeParse(named).success) throw new ApiError(400, 'invalid_organization', 'The organization id is not valid.');
    return { userId, authTimeUnix, orgId: named.toLowerCase() };
  }
  const { rows } = await sql<{ org_id: string }>`select org_id from public.list_user_memberships(${userId}::uuid)`.execute(deps.db);
  const [only, another] = rows;
  if (!only) throw new AuthGuardError('forbidden', 'You do not have access to this organization.');
  if (another) throw new ApiError(400, 'organization_required', 'Choose an organization for this request.');
  return { userId, authTimeUnix, orgId: only.org_id };
}

/**
 * Finds the program a resource belongs to and checks the caller's role on it.
 *
 * The role is checked even when nothing was found, so someone outside the organization gets the same
 * answer whether or not an id exists. It runs outside the lookup transaction because the guard uses the
 * same small pool: holding a connection while waiting for a second one can deadlock the pool.
 */
export async function authorize(
  deps: RouteDeps,
  actor: Actor,
  roles: Role[],
  findProgramId: (trx: TenantTx) => Promise<string | undefined>,
): Promise<string> {
  const programId = await withTenantTx(deps.db, actor.orgId, findProgramId);
  const scope = { userId: actor.userId, orgId: actor.orgId };
  await deps.authGuard.requireRole(programId === undefined ? scope : { ...scope, programId }, roles);
  if (programId === undefined) throw notFound();
  return programId;
}

export function authorizeProgram(deps: RouteDeps, actor: Actor, roles: Role[], programId: string): Promise<string> {
  return authorize(deps, actor, roles, async (trx) => {
    const row = await trx.selectFrom('program').select('id').where('org_id', '=', actor.orgId).where('id', '=', programId).executeTakeFirst();
    return row?.id;
  });
}

type ProgramScopedTable = 'campaign' | 'source_bucket' | 'program_tag' | 'program_stage' | 'placement_ref' | 'cost_entry';

export function authorizeRow(deps: RouteDeps, actor: Actor, roles: Role[], table: ProgramScopedTable, id: string): Promise<string> {
  const rowId = parseId(id);
  return authorize(deps, actor, roles, async (trx) => {
    const { rows } = await sql<{ program_id: string }>`
      select program_id from ${sql.table(table)} where org_id = ${actor.orgId} and id = ${rowId}
    `.execute(trx);
    return rows[0]?.program_id;
  });
}

/** For requests that need a recent sign-in (V3 §5.2). */
export function requireStepUp(deps: RouteDeps, actor: Actor, maxAgeSec: number = STEP_UP_MUTATION_MAX_AGE_S): void {
  deps.authGuard.assertStepUp(actor.authTimeUnix, maxAgeSec, Math.floor(Date.now() / 1000));
}

/** A path segment that is not a UUID cannot name anything. */
export function parseId(id: string): string {
  if (!UuidSchema.safeParse(id).success) throw notFound();
  return id.toLowerCase();
}

export interface AuditInput {
  action: AuditAction;
  target_type: string;
  target_id: string;
  row_count?: number;
  /** Identifiers, enum values and dates only. Never free text, which could contain personal data. */
  metadata: Record<string, string | number | boolean | null>;
}

export async function writeAudit(trx: TenantTx, actor: Actor, input: AuditInput): Promise<void> {
  await trx
    .insertInto('audit_log')
    .values({
      org_id: actor.orgId,
      id: uuidv7(),
      actor_type: 'user',
      actor_user_id: actor.userId,
      action: input.action,
      target_type: input.target_type,
      target_id: input.target_id,
      row_count: input.row_count ?? null,
      metadata_json: input.metadata,
    })
    .execute();
}
