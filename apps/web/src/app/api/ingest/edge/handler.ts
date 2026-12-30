import { EDGE_INGEST_MAX_BODY_BYTES, QUEUE_BATCH_MAX } from '@waggle/contracts/constants';
import type { WebEnv } from '@waggle/contracts/env';
import { UuidV7Schema } from '@waggle/contracts/primitives';
import type { Database } from '@waggle/db';
import { batchHttpStatus, ingestEdgeItems } from '@waggle/ingest';
import {
  bearerToken, isFreshUnixTimestamp, parseJsonBody, PayloadTooLargeError, readBodyWithLimit, secretTextEquals, verifyBodySignature,
} from '@waggle/ingest/http';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { ApiError, toErrorResponse } from '../../../../lib/errors';

export interface EdgeIngestDeps {
  db: Kysely<Database>;
  env: Pick<WebEnv, 'EDGE_INGEST_BEARER_TOKEN' | 'EDGE_INGEST_HMAC_SECRET'>;
  now?: () => Date;
}

/** Items stay unparsed here: one bad click must not send the whole queue batch back for a retry. */
const EdgePushSchema = z.strictObject({ events: z.array(z.unknown()) });

const unauthorized = () => new ApiError(401, 'unauthorized', 'The request could not be authenticated.', { 'WWW-Authenticate': 'Bearer' });

/** Edge-to-core push of V3 §4.2. One batch spans many tenants, so it is authenticated by the platform's own secret. */
export function createEdgeIngestHandler(getDeps: () => EdgeIngestDeps): (request: Request) => Promise<Response> {
  return async (request) => {
    try {
      const { db, env, now } = getDeps();
      const receivedAt = now?.() ?? new Date();
      const token = bearerToken(request);
      const timestamp = request.headers.get('x-timestamp');
      if (token === null || !secretTextEquals(env.EDGE_INGEST_BEARER_TOKEN, token) || !isFreshUnixTimestamp(timestamp, receivedAt)) throw unauthorized();
      const batchId = UuidV7Schema.safeParse(request.headers.get('x-batch-id'));
      if (!batchId.success) throw new ApiError(400, 'invalid_schema', 'X-Batch-Id must be a UUIDv7.');

      const body = await readBodyWithLimit(request, EDGE_INGEST_MAX_BODY_BYTES);
      const signed = verifyBodySignature({
        secret: new TextEncoder().encode(env.EDGE_INGEST_HMAC_SECRET),
        signature: request.headers.get('x-signature'),
        signedHeaders: [timestamp, batchId.data],
        body,
      });
      if (!signed) throw unauthorized();

      const push = EdgePushSchema.safeParse(parseJsonBody(body));
      if (!push.success) throw new ApiError(400, 'invalid_schema', 'The request body is not a valid batch.');
      const { events } = push.data;
      if (events.length === 0) throw new ApiError(422, 'invalid_schema', 'The batch contains no events.');
      if (events.length > QUEUE_BATCH_MAX) throw new ApiError(422, 'batch_too_large', `Send at most ${QUEUE_BATCH_MAX} events per batch.`);

      const response = await ingestEdgeItems(db, { batchId: batchId.data, receivedAt: receivedAt.toISOString() }, events);
      return Response.json(response, { status: edgeHttpStatus(response), headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
    } catch (error) {
      if (error instanceof PayloadTooLargeError) return toErrorResponse(new ApiError(413, 'payload_too_large', 'The request body is too large.'));
      return toErrorResponse(error);
    }
  };
}

/** The spec knows only 200 and 207 here. A batch of permanently bad clicks is settled, and a 4xx would make the queue retry it. */
function edgeHttpStatus(response: Parameters<typeof batchHttpStatus>[0]): number {
  const status = batchHttpStatus(response);
  return status === 422 ? 207 : status;
}
