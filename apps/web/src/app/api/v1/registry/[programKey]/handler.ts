import { verifyApiKey } from '@waggle/auth';
import type { RegistrySnapshotPort } from '@waggle/contracts/ports';
import type { Database } from '@waggle/db';
import { findProgramId, matchesEtag, registrySnapshotEtag } from '@waggle/ingest';
import { bearerToken } from '@waggle/ingest/http';
import type { Kysely } from 'kysely';
import { ApiError, toErrorResponse } from '../../../../../lib/errors';

export interface RegistryDeps {
  db: Kysely<Database>;
  registry: RegistrySnapshotPort;
}

interface RouteContext {
  params: Promise<{ programKey: string }>;
}

const forbidden = () => new ApiError(403, 'forbidden_scope', 'This key may not read this program.');

/** Signed registry snapshot for the tenant's own origin (V3 §3.5). */
export function createRegistryHandler(getDeps: () => RegistryDeps): (request: Request, context: RouteContext) => Promise<Response> {
  return async (request, { params }) => {
    try {
      const { db, registry } = getDeps();
      const token = bearerToken(request);
      const verification = token === null ? null : await verifyApiKey(db, token, 'registry');
      if (!verification?.ok) {
        if (verification?.reason === 'forbidden_scope') throw forbidden();
        throw new ApiError(401, 'unauthorized', 'The request could not be authenticated.', { 'WWW-Authenticate': 'Bearer' });
      }

      const { key } = verification;
      const { programKey } = await params;
      const programId = await findProgramId(db, key.orgId, programKey);
      // A key bound to one program gets the same answer for its siblings as for names that do not exist.
      if (key.programId !== null && key.programId !== programId) throw forbidden();
      if (programId === null) throw new ApiError(404, 'not_found', 'The program does not exist.');

      const snapshot = await registry.buildRegistrySnapshot(key.orgId, programKey);
      const etag = registrySnapshotEtag(snapshot);
      // Private: the body holds verification keys. The origin revalidates on its own schedule.
      const headers = { ETag: etag, 'Cache-Control': 'private, no-cache', Vary: 'Authorization', 'X-Content-Type-Options': 'nosniff' };
      if (matchesEtag(request.headers.get('if-none-match'), etag)) return new Response(null, { status: 304, headers });
      return Response.json(snapshot, { headers });
    } catch (error) {
      return toErrorResponse(error);
    }
  };
}
