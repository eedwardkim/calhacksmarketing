import { AuthGuardError, type AuthGuardPort, CLOCK_SKEW_MAX_S, type Role } from '@waggle/contracts';
import { type Database, type TenantTx, withTenantTx } from '@waggle/db';
import type { Kysely } from 'kysely';
import { hasProgramGrant, loadAccess, type OutreachDenial, outreachDenial, type ProgramAccess } from './access';
import { recordAudit } from './audit';
import { consumeRateLimit } from './rate-limit';
import { getSessionAuth, type SessionAuthDeps } from './session';

export type AuthGuardPortDeps = SessionAuthDeps;

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** audit_log is append-only, so a caller in a retry loop must not be able to grow it without bound. */
const DENIALS_PER_MINUTE = 30;

const forbidden = () => new AuthGuardError('forbidden', 'You do not have access to this.');

export function createAuthGuardPort(deps: AuthGuardPortDeps): AuthGuardPort {
  return {
    requireSession: (req) => requireSession(deps, req),
    requireRole: (ctx, roles) => requireRole(deps.db, ctx, roles),
    assertOutreachAllowed: (ctx) => assertOutreachAllowed(deps.db, ctx),
    assertStepUp,
  };
}

async function requireSession(deps: SessionAuthDeps, req: Request): Promise<{ userId: string; authTimeUnix: number }> {
  const found = await getSessionAuth(deps).api.getSession({
    headers: req.headers,
    // Only /api/auth/get-session extends a session, because only its response can extend the cookie too.
    query: { disableRefresh: true, disableCookieCache: true },
  });
  if (!found || found.user.deletedAt) throw new AuthGuardError('unauthorized', 'Sign in to continue.');
  // createdAt is the moment of sign-in. updatedAt slides with use and would keep step-up satisfied forever.
  return { userId: found.user.id, authTimeUnix: Math.floor(found.session.createdAt.getTime() / 1000) };
}

function assertStepUp(authTimeUnix: number, maxAgeSec: number, nowUnix: number): void {
  const age = nowUnix - authTimeUnix;
  // Written so that NaN fails. A sign-in "from the future" beyond clock skew is not a fresh one.
  if (!(age <= maxAgeSec && age >= -CLOCK_SKEW_MAX_S)) {
    throw new AuthGuardError('step_up_required', 'Sign in again to confirm this change.');
  }
}

async function requireRole(db: Kysely<Database>, ctx: { userId: string; orgId: string; programId?: string }, roles: Role[]): Promise<void> {
  const { userId, orgId, programId } = ctx;
  if (!UUID.test(orgId) || (programId !== undefined && !UUID.test(programId))) throw forbidden();
  // Decided and logged in one transaction, thrown after it commits: throwing inside would undo the entry.
  const allowed = await withTenantTx(db, orgId, async (trx) => {
    const access = await loadAccess(trx, orgId, userId, programId);
    const programOk = programId === undefined || access.program !== null;
    if (access.orgStatus === 'active' && programOk && access.rows.some((row) => roles.includes(row.role))) return true;
    await recordDenial(trx, ctx, access, 'role.denied', 'insufficient_role', { required_roles: roles });
    return false;
  });
  if (!allowed) throw forbidden();
}

async function assertOutreachAllowed(
  db: Kysely<Database>,
  ctx: { userId: string; orgId: string; programId: string; requireExport?: boolean },
): Promise<void> {
  const { userId, orgId, programId, requireExport = false } = ctx;
  if (!UUID.test(orgId) || !UUID.test(programId)) throw forbidden();
  const denial = await withTenantTx(db, orgId, async (trx): Promise<OutreachDenial | null> => {
    const access = await loadAccess(trx, orgId, userId, programId);
    const reason = outreachDenial(access, requireExport);
    if (reason) await recordDenial(trx, ctx, access, 'incomplete.access_denied', reason, { export: requireExport });
    return reason;
  });
  if (denial === null) return;
  if (denial === 'review_window_active') {
    throw new AuthGuardError('review_window_active', 'Contact data is locked while the review window is open.');
  }
  if (denial === 'role_conflict') {
    throw new AuthGuardError('forbidden', 'This account holds both reviewer and outreach roles. Ask an admin to remove one.');
  }
  throw forbidden();
}

async function recordDenial(
  trx: TenantTx,
  ctx: { userId: string; orgId: string; programId?: string },
  access: ProgramAccess,
  action: 'role.denied' | 'incomplete.access_denied',
  reason: string,
  metadata: Record<string, string[] | boolean>,
): Promise<void> {
  if (access.orgStatus === null) return; // no such organization, so there is no log to write to
  // Anyone can sign in and name any organization. Someone without a role in it must not write to its tables.
  if (access.rows.length === 0 && !(await hasProgramGrant(trx, ctx.orgId, ctx.userId))) return;
  const { allowed } = await consumeRateLimit(trx, ctx.orgId, `audit-denial:${ctx.userId}`, DENIALS_PER_MINUTE, 60);
  if (!allowed) return;
  await recordAudit(trx, {
    orgId: ctx.orgId,
    actor: { type: 'user', userId: ctx.userId },
    action,
    targetType: ctx.programId === undefined ? 'organization' : 'program',
    targetId: ctx.programId ?? ctx.orgId,
    reason,
    metadata,
  });
}
