import { AdminRuleError, type AdminRuleCode, listUserOrganizations } from '@waggle/auth';
import { STEP_UP_MUTATION_MAX_AGE_S } from '@waggle/contracts/constants';
import type { AuthGuardPort, RateLimitPort } from '@waggle/contracts/ports';
import { UuidSchema } from '@waggle/contracts/primitives';
import { type Database, isPgError } from '@waggle/db';
import type { Kysely } from 'kysely';
import type { z } from 'zod';
import { getContainer } from '../../../../../lib/container';
import { getWebEnv } from '../../../../../lib/env';
import { ApiError, toErrorResponse } from '../../../../../lib/errors';

// Shared by the audit and settings routes: session, organization, CSRF, body parsing and error copy.

export interface OrgRouteDeps {
  db: Kysely<Database>;
  authGuard: AuthGuardPort;
  rateLimit: RateLimitPort;
  /** Origin of BETTER_AUTH_URL. */
  appOrigin: string;
}

export function orgRouteDeps(): OrgRouteDeps {
  const { db, authGuard, rateLimit } = getContainer();
  return { db, authGuard, rateLimit, appOrigin: new URL(getWebEnv().BETTER_AUTH_URL).origin };
}

export interface OrgCall<Params> {
  req: Request;
  query: URLSearchParams;
  params: Params;
  userId: string;
  orgId: string;
  /** Throws step_up_required unless the user signed in within the last five minutes. */
  assertFreshSignIn: () => void;
}

/**
 * Wraps a handler that acts inside one organization. Knowing the organization is not access to it: every
 * handler still calls requireRole. No handler ever reads a step-up claim from the client.
 */
export function orgRoute<Deps extends OrgRouteDeps, Params = Record<string, never>>(
  getDeps: () => Deps,
  handler: (call: OrgCall<Params>, deps: Deps) => Promise<Response>,
): (req: Request, context: { params: Promise<Params> }) => Promise<Response> {
  return async (req, context) => {
    try {
      const deps = getDeps();
      if (req.method !== 'GET') assertSameOrigin(req, deps.appOrigin);
      const { userId, authTimeUnix } = await deps.authGuard.requireSession(req);
      const query = new URL(req.url).searchParams;
      const orgId = await resolveOrg(deps.db, query.get('org_id'), userId);
      const assertFreshSignIn = () =>
        deps.authGuard.assertStepUp(authTimeUnix, STEP_UP_MUTATION_MAX_AGE_S, Math.floor(Date.now() / 1000));
      return await handler({ req, query, params: await context.params, userId, orgId, assertFreshSignIn }, deps);
    } catch (error) {
      // Deferred constraints fire at COMMIT, so database rules are translated here, outside every transaction.
      return toErrorResponse(translate(error));
    }
  };
}

/** The session cookie is SameSite=Lax; this also covers sibling subdomains, which count as same-site. */
function assertSameOrigin(req: Request, appOrigin: string): void {
  const site = req.headers.get('sec-fetch-site');
  const origin = req.headers.get('origin');
  const foreign = site !== null ? site !== 'same-origin' && site !== 'none' : origin !== null && origin !== appOrigin;
  if (foreign) throw new ApiError(403, 'cross_site_request', 'This request did not come from the app.');
}

async function resolveOrg(db: Kysely<Database>, requested: string | null, userId: string): Promise<string> {
  if (requested !== null) return parseId(requested);
  const organizations = await listUserOrganizations(db, userId);
  if (organizations.length > 1) throw new ApiError(400, 'org_required', 'Choose an organization with the org_id parameter.');
  if (!organizations[0]) throw new ApiError(403, 'forbidden', 'You do not have access to this.');
  return organizations[0].orgId;
}

export function parseId(value: string): string {
  const id = UuidSchema.safeParse(value);
  if (!id.success) throw new ApiError(400, 'invalid_id', 'An id in this request is not valid.');
  return id.data.toLowerCase();
}

const MAX_BODY_BYTES = 64 * 1024;

/** The JSON content type is required because a cross-site form cannot send it without a preflight. */
export async function readJson<Schema extends z.ZodType>(req: Request, schema: Schema): Promise<z.output<Schema>> {
  if (!/^application\/json\s*(?:;|$)/i.test(req.headers.get('content-type') ?? '')) {
    throw new ApiError(415, 'unsupported_media_type', 'Send this request as JSON.');
  }
  let value: unknown;
  const text = await readText(req);
  try {
    value = JSON.parse(text);
  } catch {
    throw new ApiError(400, 'invalid_json', 'The request body is not valid JSON.');
  }
  return parseInput(schema, value);
}

/** Zod messages can quote the input, which may be a secret, so the reply stays generic. */
export function parseInput<Schema extends z.ZodType>(schema: Schema, value: unknown): z.output<Schema> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ApiError(422, 'invalid_request', 'Some fields are missing or not valid. Check them and try again.');
  return parsed.data;
}

async function readText(req: Request): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = req.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new ApiError(413, 'payload_too_large', 'The request is too large.');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function enforceRateLimit(
  { rateLimit }: OrgRouteDeps, { orgId, userId }: { orgId: string; userId: string }, name: string, limit: number, windowSec: number,
): Promise<void> {
  const { allowed, retryAfterSec } = await rateLimit.consume(orgId, `${name}:${userId}`, limit, windowSec);
  if (!allowed) throw new ApiError(429, 'rate_limited', 'Too many requests. Try again shortly.', { 'Retry-After': String(retryAfterSec) });
}

/** Parses its own output, so a field outside the contract fails here instead of reaching the client. */
export function respond<Schema extends z.ZodType>(schema: Schema, data: z.input<Schema>, status = 200): Response {
  return Response.json(schema.parse(data), {
    status,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}

const RULES: Record<AdminRuleCode, [status: number, message: string]> = {
  forbidden: [403, 'You do not have access to this.'],
  owner_required: [403, 'Only an owner can add, change or remove an owner.'],
  last_owner: [409, 'An organization needs at least one owner. Add another owner first.'],
  unknown_user: [422, 'That user does not exist or can no longer sign in.'],
  unknown_program: [422, 'That program does not exist in this organization.'],
  unknown_connection: [422, 'That connection does not exist in this organization.'],
  connection_unusable: [422, 'That connection is disabled or belongs to another program.'],
  connection_not_ingest_capable: [422, 'That connection cannot receive conversion events.'],
  connector_required: [422, 'An ingest key needs a connection.'],
  not_found: [404, 'This item does not exist.'],
};

export const isReviewWindowConflict = (error: unknown): boolean => isPgError(error, '23514', 'enforce_review_window_mutex');

function translate(error: unknown): unknown {
  if (error instanceof AdminRuleError) return new ApiError(RULES[error.code][0], error.code, RULES[error.code][1]);
  if (isReviewWindowConflict(error)) {
    return new ApiError(409, 'review_window_conflict',
      'Nobody can hold reviewer together with outreach or export access while the review window is open. Remove one of the roles or close the review window first.');
  }
  if (isPgError(error, '23514', 'placement_ref_published_form')) {
    return new ApiError(409, 'links_need_connection',
      'Published direct links depend on this connection. Retire them or connect another origin that logs arrivals first.');
  }
  return error;
}
