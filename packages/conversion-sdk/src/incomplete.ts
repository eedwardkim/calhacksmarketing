import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import {
  type ApiErrorDto,
  CLOCK_SKEW_MAX_S,
  decodeKey32,
  type IncompleteRequestDto,
  IncompleteRequestDtoSchema,
  type IncompleteResponseDto,
  IncompleteResponseDtoSchema,
  Iso8601Schema,
  type ReminderRequestDto,
  ReminderRequestDtoSchema,
  type ReminderResponseDto,
  ReminderResponseDtoSchema,
  UuidSchema,
  UuidV7Schema,
} from '@waggle/contracts';
import { z } from 'zod';
import { equalConstantTime, fromBase64Url } from './bytes';
import type { OriginProgramConfig } from './config';

// Origin side of POST /incomplete and POST /incomplete/reminders (V3 §4.3). These are the only endpoints
// that hand personal data to Waggle, so every check fails closed and no failure says why in detail.

/** Carries the assertion JWT, because Authorization already carries the service token. */
export const INCOMPLETE_ASSERTION_HEADER = 'X-Waggle-Assertion';

const ASSERTION_TTL_S = 60;
const ED25519_SIGNATURE_BYTES = 64;
// Both requests are a handful of short fields. The cursor is the only one without a natural size.
const MAX_BODY_BYTES = 16_384;

// RFC 7515 §4.1.11: a token with an extension that we do not understand is invalid. We understand none.
const AssertionHeaderSchema = z.object({ alg: z.literal('EdDSA'), kid: z.string(), crit: z.never().optional() });

const AssertionClaimsSchema = z
  .strictObject({
    iss: z.literal('waggle-web'),
    aud: z.literal('waggle-origin-incomplete'),
    jti: UuidV7Schema,
    sub: UuidSchema,
    org_id: UuidSchema,
    program_key: z.string(),
    role: z.literal('outreach'),
    iat: z.int(),
    exp: z.int(),
  })
  .refine((claims) => claims.exp === claims.iat + ASSERTION_TTL_S);
export type IncompleteAssertion = z.infer<typeof AssertionClaimsSchema>;

export interface AssertionExpectation {
  config: Pick<OriginProgramConfig, 'orgId' | 'programKey'>;
  /** INCOMPLETE_ASSERTION_PUBLIC_KEY_B64 */
  assertionPublicKeyB64: string;
  /** INCOMPLETE_ASSERTION_KID */
  expectedKid: string;
  now: Date;
}

/**
 * The claims of a genuine assertion for this program, or null. An origin that maps Waggle users to its own
 * staff can call it before the handler and apply its own access rules to `sub`.
 */
export function verifyIncompleteAssertion(token: string, expect: AssertionExpectation): IncompleteAssertion | null {
  const [header = '', payload = '', signatureText = '', ...rest] = token.split('.');
  const signature = fromBase64Url(signatureText);
  if (rest.length > 0 || signature?.length !== ED25519_SIGNATURE_BYTES) return null;

  // The token never chooses the algorithm. Otherwise "none", or HS256 keyed with the public key, would pass.
  const parsedHeader = AssertionHeaderSchema.safeParse(parseJson(fromBase64Url(header)));
  if (!parsedHeader.success || parsedHeader.data.kid !== expect.expectedKid) return null;
  const publicKey = decodeKey32(expect.assertionPublicKeyB64);
  if (!ed25519.verify(signature, utf8ToBytes(`${header}.${payload}`), publicKey, { zip215: false })) return null;

  const claims = AssertionClaimsSchema.safeParse(parseJson(fromBase64Url(payload)));
  if (!claims.success) return null;
  const { org_id, program_key, iat, exp } = claims.data;
  // One signer serves every tenant and program.
  if (org_id.toLowerCase() !== expect.config.orgId.toLowerCase() || program_key !== expect.config.programKey) return null;
  const nowUnix = expect.now.getTime() / 1000;
  return nowUnix >= iat - CLOCK_SKEW_MAX_S && nowUnix <= exp + CLOCK_SKEW_MAX_S ? claims.data : null;
}

function parseJson(bytes: Uint8Array | null): unknown {
  if (!bytes) return undefined;
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  }
}

/** Static codes only: the underlying error can quote a row. */
export type IncompleteWarning = 'origin_failure' | 'invalid_origin_response';

export interface IncompleteHandlerDeps extends Omit<AssertionExpectation, 'config' | 'now'> {
  config: Pick<OriginProgramConfig, 'orgId' | 'programKey' | 'manifest'>;
  /** INCOMPLETE_SERVICE_TOKEN */
  serviceToken: string;
  /** Read from the origin's own state. Waggle's view of the review window is not proof. */
  isReviewWindowActive(): Promise<boolean>;
  /** Must return people with an unfinished submission only, whatever the query says. */
  listIncomplete(query: IncompleteRequestDto): Promise<IncompleteResponseDto>;
  /** Owns idempotency, cooldown, caps and opt-outs. */
  sendReminders(request: ReminderRequestDto): Promise<ReminderResponseDto>;
  now: () => Date;
  onWarning?: (warning: IncompleteWarning) => void;
}

export interface IncompleteHandlers {
  incomplete(request: Request): Promise<Response>;
  reminders(request: Request): Promise<Response>;
}

export function createIncompleteHandlers(deps: IncompleteHandlerDeps): IncompleteHandlers {
  const { manifest } = deps.config;
  const serviceTokenDigest = sha256(utf8ToBytes(deps.serviceToken));

  function isAuthorized(headers: Headers): boolean {
    const presented = /^Bearer ([\x21-\x7e]+)$/i.exec(headers.get('Authorization') ?? '')?.[1];
    // Comparing digests hides the length of the token as well.
    if (presented === undefined || !equalConstantTime(sha256(utf8ToBytes(presented)), serviceTokenDigest)) return false;
    const assertion = headers.get(INCOMPLETE_ASSERTION_HEADER) ?? '';
    return verifyIncompleteAssertion(assertion, { ...deps, now: deps.now() }) !== null;
  }

  function endpoint<Input>(enabled: boolean, schema: z.ZodType<Input>, answer: (input: Input) => Promise<unknown>) {
    return async (request: Request): Promise<Response> => {
      try {
        if (!enabled) throw new Refusal('not_found');
        if (request.method !== 'POST') throw new Refusal('method_not_allowed');
        if (!isAuthorized(request.headers)) throw new Refusal('unauthorized');
        // Read first: a slowly sent body must not stretch the time between the review check and the lookup.
        const body = await readBody(request);
        // Anything but a clear "no" counts as active.
        if ((await deps.isReviewWindowActive()) !== false) throw new Refusal('review_window_active');
        return respond(200, await answer(parseInput(body, schema)));
      } catch (error) {
        if (error instanceof Refusal) return refuse(error.code);
        deps.onWarning?.(error instanceof InvalidOriginResponse ? 'invalid_origin_response' : 'origin_failure');
        return refuse('internal_error');
      }
    };
  }

  return {
    incomplete: endpoint(manifest.supports_incomplete_pii_lookup, IncompleteRequestDtoSchema, async (query) => {
      const page = await deps.listIncomplete(query);
      return checkedResponse(() => IncompleteResponseDtoSchema.parse(withHourlyActivity(page)));
    }),
    reminders: endpoint(manifest.supports_origin_reminders, ReminderRequestDtoSchema, async (input) => {
      const run = await deps.sendReminders(input);
      return checkedResponse(() => ReminderResponseDtoSchema.parse(run));
    }),
  };
}

class InvalidOriginResponse extends Error {
  override name = 'InvalidOriginResponse';
}

/** The DTOs are strict, so a store that selects one column too many gets an error instead of leaking it. */
function checkedResponse<Output>(build: () => Output): Output {
  try {
    return build();
  } catch {
    throw new InvalidOriginResponse();
  }
}

function withHourlyActivity(page: IncompleteResponseDto): IncompleteResponseDto {
  return { ...page, items: page.items.map((item) => ({ ...item, last_active_at_hour: toUtcHour(item.last_active_at_hour) })) };
}

function toUtcHour(timestamp: string): string {
  // The schema refuses a time without an offset, which Date would read in the server's own time zone.
  const instant = new Date(Iso8601Schema.parse(timestamp));
  return `${instant.toISOString().slice(0, 13)}:00:00Z`;
}

/** Counts while streaming, because Content-Length can be absent or wrong. */
async function readBody(request: Request): Promise<Uint8Array> {
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  while (reader) {
    const { done, value } = await reader.read().catch(() => {
      throw new Refusal('invalid_request'); // the caller hung up, which is no fault of the origin
    });
    if (done) break;
    received += value.byteLength;
    if (received > MAX_BODY_BYTES) {
      void reader.cancel().catch(() => undefined);
      throw new Refusal('payload_too_large');
    }
    chunks.push(value);
  }
  return concatBytes(...chunks);
}

function parseInput<Input>(body: Uint8Array, schema: z.ZodType<Input>): Input {
  const parsed = schema.safeParse(parseJson(body));
  if (parsed.success) return parsed.data;
  // Looking up one person, or the people behind one source, must be impossible by design (V3 §4.3).
  const hasUnknownKey = parsed.error.issues.some((issue) => issue.code === 'unrecognized_keys');
  throw new Refusal(hasUnknownKey ? 'forbidden_filter' : 'invalid_request');
}

const REFUSALS = {
  unauthorized: [401, 'Authentication failed.'],
  review_window_active: [403, 'Not available while a review window is active.'],
  not_found: [404, 'Not found.'],
  method_not_allowed: [405, 'Use POST.'],
  payload_too_large: [413, 'The request body is too large.'],
  forbidden_filter: [400, 'The request contains a field that is not allowed.'],
  invalid_request: [400, 'The request is invalid.'],
  internal_error: [500, 'Something went wrong.'],
} as const satisfies Record<string, readonly [status: number, message: string]>;
type RefusalCode = keyof typeof REFUSALS;

class Refusal extends Error {
  override name = 'Refusal';

  constructor(readonly code: RefusalCode) {
    super(code);
  }
}

function refuse(code: RefusalCode): Response {
  const [status, message] = REFUSALS[code];
  const body: ApiErrorDto = { error: { code, message, request_id: null } };
  return respond(status, body, code === 'method_not_allowed' ? { Allow: 'POST' } : {});
}

function respond(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return Response.json(body, {
    status,
    headers: { ...headers, 'Cache-Control': 'no-store', Pragma: 'no-cache', 'X-Content-Type-Options': 'nosniff' },
  });
}
