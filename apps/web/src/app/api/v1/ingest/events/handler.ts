import { openSigningSecret, type ResolvedApiKey, SigningSecretError, verifyApiKey } from '@waggle/auth';
import { INGEST_MAX_BODY_BYTES, INGEST_MAX_EVENTS } from '@waggle/contracts/constants';
import type { WebEnv } from '@waggle/contracts/env';
import { type IngestBatchShell, IngestBatchShellSchema } from '@waggle/contracts/ingest';
import type { Database } from '@waggle/db';
import { batchHttpStatus, ingestEventBatch, IngestRequestError } from '@waggle/ingest';
import { bearerToken, isFreshUnixTimestamp, parseJsonBody, PayloadTooLargeError, readBodyWithLimit, verifyBodySignature } from '@waggle/ingest/http';
import type { Kysely } from 'kysely';
import { ApiError, toErrorResponse } from '../../../../../lib/errors';

export interface IngestEventsDeps {
  db: Kysely<Database>;
  env: Pick<WebEnv, 'INGEST_HMAC_KEYS_JSON' | 'CLICK_REF_EDGE_KEYS_JSON' | 'CLICK_REF_ORIGIN_KEYS_JSON' | 'ERASURE_LEDGER_KEYS_JSON'>;
  now?: () => Date;
}

// One message for every authentication failure, so a caller cannot tell which part was wrong.
const unauthorized = () => new ApiError(401, 'unauthorized', 'The request could not be authenticated.', { 'WWW-Authenticate': 'Bearer' });
const forbidden = () => new ApiError(403, 'forbidden_scope', 'This key may not write to this program.');

/** Unified core ingest of V3 §4.1. */
export function createIngestEventsHandler(getDeps: () => IngestEventsDeps): (request: Request) => Promise<Response> {
  return async (request) => {
    try {
      const deps = getDeps();
      const receivedAt = (deps.now ?? (() => new Date()))();
      const { key, secret, timestamp } = await authenticate(deps, request, receivedAt);
      const body = await readBodyWithLimit(request, INGEST_MAX_BODY_BYTES);
      if (!verifyBodySignature({ secret, signature: request.headers.get('x-signature'), signedHeaders: [timestamp], body })) throw unauthorized();

      const batch = parseBatch(parseJsonBody(body));
      const response = await ingestEventBatch(
        deps,
        { orgId: key.orgId, apiKeyId: key.apiKeyId, apiKeyProgramId: key.programId, connectorId: key.connectorId, receivedAt: receivedAt.toISOString() },
        batch,
      );
      return Response.json(response, { status: batchHttpStatus(response), headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
    } catch (error) {
      return toErrorResponse(asApiError(error));
    }
  };
}

type IngestKey = ResolvedApiKey & { connectorId: string };

/** Everything that can be checked without the body comes first: an unknown caller never makes the server buffer 2 MiB. */
async function authenticate(deps: IngestEventsDeps, request: Request, now: Date): Promise<{ key: IngestKey; secret: Uint8Array; timestamp: string }> {
  const token = bearerToken(request);
  const timestamp = request.headers.get('x-timestamp');
  if (token === null || !isFreshUnixTimestamp(timestamp, now)) throw unauthorized();
  const verification = await verifyApiKey(deps.db, token, 'ingest', now);
  if (!verification.ok) throw verification.reason === 'forbidden_scope' ? forbidden() : unauthorized();
  const { key } = verification;
  // The connection decides capabilities, event ownership and dedupe namespaces, so a key without one is unusable.
  if (key.connectorId === null) throw forbidden();
  if (key.signingSecretEnc === null) throw unauthorized();
  const secret = openSigningSecret(deps.env.INGEST_HMAC_KEYS_JSON, key, key.signingSecretEnc, now);
  return { key: { ...key, connectorId: key.connectorId }, secret, timestamp };
}

function parseBatch(json: unknown): IngestBatchShell {
  const parsed = IngestBatchShellSchema.safeParse(json);
  if (parsed.success) return parsed.data;
  const events = typeof json === 'object' && json !== null ? (json as { events?: unknown }).events : undefined;
  if (Array.isArray(events) && events.length > INGEST_MAX_EVENTS) {
    throw new ApiError(422, 'batch_too_large', `Send at most ${INGEST_MAX_EVENTS} events per batch.`);
  }
  if (Array.isArray(events) && events.length === 0) throw new ApiError(422, 'invalid_schema', 'The batch contains no events.');
  throw new ApiError(400, 'invalid_schema', 'The request body is not a valid batch.');
}

function asApiError(error: unknown): unknown {
  if (error instanceof PayloadTooLargeError) return new ApiError(413, 'payload_too_large', 'The request body is too large.');
  if (error instanceof IngestRequestError) {
    return error.code === 'forbidden_scope' ? forbidden() : new ApiError(422, 'unknown_program_key', 'The program key is not known.');
  }
  if (error instanceof SigningSecretError) {
    // The key is genuine but this server cannot check its signatures: a missing entry in the keyring.
    console.error('[ingest] signing secret cannot be opened');
    return unauthorized();
  }
  return error;
}
