import { InvalidCursorError, listAudit } from '@waggle/auth';
import { AuditListDtoSchema } from '@waggle/contracts/dtos';
import { AuditActionSchema } from '@waggle/contracts/enums';
import { z } from 'zod';
import { ApiError } from '../../../lib/errors';
import { enforceRateLimit, type OrgCall, type OrgRouteDeps, parseInput, respond } from '../settings/roles/_lib/org-request';

const QuerySchema = z.object({
  limit: z.string().regex(/^\d{1,3}$/).transform(Number).pipe(z.int().min(1).max(100)).default(50),
  cursor: z.string().min(1).max(200).optional(),
  action: AuditActionSchema.optional(),
});

export async function getAudit({ query, orgId, userId }: OrgCall<unknown>, deps: OrgRouteDeps): Promise<Response> {
  // Organization-wide roles only: the feed covers every program.
  await deps.authGuard.requireRole({ userId, orgId }, ['owner', 'admin', 'analyst']);
  await enforceRateLimit(deps, { orgId, userId }, 'audit.list', 60, 60);
  const { limit, cursor, action } = parseInput(QuerySchema, Object.fromEntries(query));
  try {
    return respond(AuditListDtoSchema, await listAudit(deps.db, { orgId, limit, cursor, action }));
  } catch (error) {
    if (error instanceof InvalidCursorError) throw new ApiError(400, 'invalid_cursor', 'This page link is no longer valid. Start from the first page.');
    throw error;
  }
}
