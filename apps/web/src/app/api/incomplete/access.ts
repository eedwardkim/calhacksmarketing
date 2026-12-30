import { consumeRateLimit } from '@waggle/auth/rate-limit';
import { recordAudit } from '@waggle/auth';
import { readStoredManifest } from '@waggle/connector-sdk';
import type { WebEnv } from '@waggle/contracts/env';
import type { RateLimitPort } from '@waggle/contracts/ports';
import { type TenantTx, withTenantTx } from '@waggle/db';
import { ApiError } from '../../../lib/errors';
import { type Actor, authenticate } from '../programs/_shared/access';
import { notFound, type RouteDeps } from '../programs/_shared/http';

export type IncompleteEnv = Pick<
  WebEnv,
  | 'BETTER_AUTH_URL'
  | 'INCOMPLETE_ORIGIN_URL'
  | 'INCOMPLETE_SERVICE_TOKEN'
  | 'INCOMPLETE_ASSERTION_KID'
  | 'INCOMPLETE_ASSERTION_PRIVATE_KEY_B64'
  | 'INCOMPLETE_ALLOWED_ORG_ID'
  | 'INCOMPLETE_ALLOWED_CONNECTION_ID'
>;

export interface IncompleteDeps extends RouteDeps {
  rateLimit: RateLimitPort;
  env: IncompleteEnv;
  fetch: typeof fetch;
  now: () => Date;
}

export interface ProgramScope {
  actor: Actor;
  programId: string;
  /** The immutable slug, which the origin knows the program by. */
  programKey: string;
}

/** Same bound as the denials that the guard writes, and the same counter. */
const DENIALS_PER_MINUTE = 30;

export type OriginBinding = { status: 'bound'; supportsReminders: boolean } | { status: 'origin_binding_unset' | 'origin_binding_denied' };

/**
 * Whether this program may use the one global origin (V3 §4.3). The operator names the organization and the
 * connection; a manifest flag alone is only a claim that any admin could make.
 */
export async function loadOriginBinding(
  trx: TenantTx,
  env: Pick<IncompleteEnv, 'INCOMPLETE_ALLOWED_ORG_ID' | 'INCOMPLETE_ALLOWED_CONNECTION_ID'>,
  orgId: string,
  programId: string,
): Promise<OriginBinding> {
  const { INCOMPLETE_ALLOWED_ORG_ID: allowedOrg, INCOMPLETE_ALLOWED_CONNECTION_ID: allowedConnection } = env;
  if (!allowedOrg || !allowedConnection) return { status: 'origin_binding_unset' };
  if (orgId.toLowerCase() !== allowedOrg.toLowerCase()) return { status: 'origin_binding_denied' };
  const connection = await trx
    .selectFrom('connection')
    .select('capability_manifest_json')
    .where('org_id', '=', orgId)
    .where('id', '=', allowedConnection)
    .where('program_id', '=', programId) // never an organization-wide connection, nor one of a sibling program
    .where('status', '=', 'active')
    .executeTakeFirst();
  const stored = connection && readStoredManifest(connection.capability_manifest_json);
  if (!stored?.valid || !stored.manifest.supports_incomplete_pii_lookup) return { status: 'origin_binding_denied' };
  return { status: 'bound', supportsReminders: stored.manifest.supports_origin_reminders };
}

/**
 * Session, organization, program, outreach role and origin binding, in this order (V3 §4.3, §5.2). The
 * review window and the roles are always checked first, so their denials are audited for unbound programs too.
 */
export async function authorizeIncomplete(
  request: Request,
  deps: IncompleteDeps,
  programId: string,
  { requireExport = false, reminders = false }: { requireExport?: boolean; reminders?: boolean } = {},
): Promise<ProgramScope> {
  const actor = await authenticate(request, deps);
  const { orgId, userId } = actor;
  const program = await withTenantTx(deps.db, orgId, (trx) =>
    trx.selectFrom('program').select('slug').where('org_id', '=', orgId).where('id', '=', programId).executeTakeFirst(),
  );
  // Outside the transaction, because the guard takes a connection of its own from the same small pool. It
  // refuses an unknown program like one without a role, so the answer does not tell which ids exist.
  await deps.authGuard.assertOutreachAllowed({ userId, orgId, programId, requireExport });
  if (!program) throw notFound();

  const refusal = await withTenantTx(deps.db, orgId, async (trx) => {
    const binding = await loadOriginBinding(trx, deps.env, orgId, programId);
    if (binding.status === 'bound' && (binding.supportsReminders || !reminders)) return null;
    const reason = binding.status === 'bound' ? 'origin_binding_denied' : binding.status;
    const { allowed } = await consumeRateLimit(trx, orgId, `audit-denial:${userId}`, DENIALS_PER_MINUTE, 60);
    if (allowed) {
      await recordAudit(trx, {
        orgId, actor: { type: 'user', userId }, action: 'incomplete.access_denied', targetType: 'program', targetId: programId, reason,
      });
    }
    return reason;
  });
  // The same answer for every cause. Thrown after the entry has committed.
  if (refusal) throw new ApiError(403, 'incomplete_origin_unbound', 'This feature is not enabled for this program.');
  return { actor, programId, programKey: program.slug };
}
