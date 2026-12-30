import {
  DeliveryBodyError, isFreshTimestamp, type ParsedDeliveries, parseDeliveryEvents, SENDGRID_CONNECTOR_TYPE, SENDGRID_SIGNATURE_HEADER,
  SENDGRID_TIMESTAMP_HEADER, SendgridWebhookConfigSchema, verifySendgridSignature,
} from '@waggle/connectors-sendgrid';
import { SENDGRID_MAX_BODY_BYTES } from '@waggle/contracts/constants';
import type { WebEnv } from '@waggle/contracts/env';
import { decodeKey32, UuidSchema } from '@waggle/contracts/primitives';
import { type Database, type JsonValue, withTenantTx } from '@waggle/db';
import { PayloadTooLargeError, readBodyWithLimit } from '@waggle/ingest/http';
import { type Kysely, sql } from 'kysely';
import { ApiError, toErrorResponse } from '../../../../../lib/errors';
import { storeDeliveries } from './store';

export interface SendgridWebhookDeps {
  db: Kysely<Database>;
  env: Pick<WebEnv, 'MESSAGE_HASH_KEY_B64'>;
  now?: () => Date;
}

/**
 * Delivery events for aggregate counters (V3 §4.4). The caller has no session: the signature is its only
 * credential, so no body is parsed before it verifies, and a 401 does not say which check failed.
 */
export function createSendgridWebhookHandler(
  getDeps: () => SendgridWebhookDeps,
): (request: Request, context: { params: Promise<{ connectionId: string }> }) => Promise<Response> {
  return async (request, { params }) => {
    try {
      const { db, env, now = () => new Date() } = getDeps();
      // Lowercase, because the id is part of the dedupe namespace and of the lock name.
      const id = UuidSchema.toLowerCase().safeParse((await params).connectionId);
      if (!id.success) throw notFound();
      const rawBody = await readBody(request);
      const connection = await resolveConnection(db, id.data);
      const receivedAt = now();
      const allowedCategories = authenticate(request.headers, rawBody, connection.config_json, receivedAt);
      if (connection.program_id === null) {
        throw new ApiError(422, 'program_required', 'This connection is not assigned to a program.');
      }

      const { records, dropped } = parseBody(rawBody, allowedCategories, receivedAt);
      const target = {
        orgId: connection.org_id, programId: connection.program_id, connectionId: id.data,
        messageHashKey: decodeKey32(env.MESSAGE_HASH_KEY_B64), receivedAt,
      };
      const accepted = records.length === 0 ? 0 : await withTenantTx(db, target.orgId, (trx) => storeDeliveries(trx, target, records));
      return Response.json(
        { accepted, duplicate: records.length - accepted, dropped },
        { headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } },
      );
    } catch (error) {
      return toErrorResponse(error);
    }
  };
}

const notFound = () => new ApiError(404, 'not_found', 'This webhook does not exist.');

async function readBody(request: Request): Promise<Uint8Array> {
  try {
    return await readBodyWithLimit(request, SENDGRID_MAX_BODY_BYTES);
  } catch (error) {
    if (error instanceof PayloadTooLargeError) throw new ApiError(413, 'payload_too_large', 'The request is too large.');
    throw error;
  }
}

interface ResolvedConnection {
  org_id: string;
  program_id: string | null;
  connector_type: string;
  status: string;
  config_json: JsonValue;
}

/** Runs before a tenant is known. Unknown, disabled, suspended and other connection types all look the same from outside. */
async function resolveConnection(db: Kysely<Database>, connectionId: string): Promise<ResolvedConnection> {
  const { rows } = await sql<ResolvedConnection>`
    select org_id, program_id, connector_type, status, config_json from public.resolve_connection_for_webhook(${connectionId}::uuid)
  `.execute(db);
  const connection = rows[0];
  if (!connection || connection.connector_type !== SENDGRID_CONNECTOR_TYPE || connection.status !== 'active') throw notFound();
  return connection;
}

/** Returns the category allow list of a delivery that is authentic and recent. */
function authenticate(headers: Headers, rawBody: Uint8Array, configJson: JsonValue, now: Date): string[] {
  const config = SendgridWebhookConfigSchema.safeParse(configJson);
  const timestamp = headers.get(SENDGRID_TIMESTAMP_HEADER);
  const signatureB64 = headers.get(SENDGRID_SIGNATURE_HEADER);
  if (
    !config.success || signatureB64 === null || !isFreshTimestamp(timestamp, now) ||
    !verifySendgridSignature({ publicKeyPem: config.data.sendgrid_public_key_pem, signatureB64, timestamp, rawBody })
  ) {
    throw new ApiError(401, 'invalid_signature', 'The signature of this request could not be verified.');
  }
  return config.data.allowed_categories;
}

/** The native SyntaxError quotes the input, which holds recipient addresses, so it never leaves this function. */
function parseBody(rawBody: Uint8Array, allowedCategories: readonly string[], now: Date): ParsedDeliveries {
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(rawBody));
  } catch {
    throw new ApiError(400, 'invalid_json', 'The request body is not valid JSON.');
  }
  try {
    return parseDeliveryEvents(body, { allowedCategories, now });
  } catch (error) {
    if (error instanceof DeliveryBodyError) throw new ApiError(400, 'invalid_body', 'The request body must be a list of events.');
    throw error;
  }
}
