import { ed25519 } from '@noble/curves/ed25519.js';
import {
  ApiErrorDtoSchema, type IncompleteRequestDto, type IncompleteResponseDto, IncompleteResponseDtoSchema, type ReminderRequestDto,
  type ReminderResponseDto, ReminderResponseDtoSchema,
} from '@waggle/contracts/dtos';
import { decodeKey32 } from '@waggle/contracts/primitives';
import { INCOMPLETE_ASSERTION_HEADER } from '@waggle/conversion-sdk';
import { v7 as uuidv7 } from 'uuid';
import type { z } from 'zod';
import { ApiError } from '../../../lib/errors';
import type { IncompleteDeps, ProgramScope } from './access';

// The only outbound calls of these routes. Nothing here is logged: requests carry credentials, and
// responses carry contact data.

const ASSERTION_TTL_S = 60;
const TIMEOUT_MS = 10_000;
/** 100 people fit many times over. */
const MAX_RESPONSE_BYTES = 1_048_576;

type OriginDeps = Pick<IncompleteDeps, 'env' | 'fetch' | 'now'>;

/** Proves to the origin who asks and for which program, for 60 seconds (V3 §4.3). */
export function mintAssertion({ env, now }: Pick<OriginDeps, 'env' | 'now'>, { actor, programKey }: ProgramScope): string {
  const iat = Math.floor(now().getTime() / 1000);
  const claims = {
    iss: 'waggle-web',
    aud: 'waggle-origin-incomplete',
    jti: uuidv7(),
    sub: actor.userId,
    org_id: actor.orgId,
    program_key: programKey,
    role: 'outreach',
    iat,
    exp: iat + ASSERTION_TTL_S,
  };
  const signed = `${encode({ alg: 'EdDSA', kid: env.INCOMPLETE_ASSERTION_KID, typ: 'JWT' })}.${encode(claims)}`;
  const signature = ed25519.sign(Buffer.from(signed), decodeKey32(env.INCOMPLETE_ASSERTION_PRIVATE_KEY_B64));
  return `${signed}.${Buffer.from(signature).toString('base64url')}`;
}

const encode = (value: object): string => Buffer.from(JSON.stringify(value)).toString('base64url');

export function fetchIncomplete(deps: OriginDeps, scope: ProgramScope, query: IncompleteRequestDto): Promise<IncompleteResponseDto> {
  return post(deps, scope, 'incomplete', query, IncompleteResponseDtoSchema);
}

export async function sendReminders(deps: OriginDeps, scope: ProgramScope, body: ReminderRequestDto): Promise<ReminderResponseDto> {
  const run = await post(deps, scope, 'incomplete/reminders', body, ReminderResponseDtoSchema);
  // An answer to another request must not be shown as the result of this one.
  if (run.idempotency_key.toLowerCase() !== body.idempotency_key.toLowerCase() || run.dry_run !== body.dry_run) throw invalidResponse();
  return run;
}

async function post<T>(deps: OriginDeps, scope: ProgramScope, path: string, body: object, schema: z.ZodType<T>): Promise<T> {
  const { INCOMPLETE_ORIGIN_URL: base, INCOMPLETE_SERVICE_TOKEN: token } = deps.env;
  let status: number;
  let text: string;
  try {
    const response = await deps.fetch(new URL(path, base.endsWith('/') ? base : `${base}/`), {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        [INCOMPLETE_ASSERTION_HEADER]: mintAssertion(deps, scope),
      },
      body: JSON.stringify(body),
      cache: 'no-store',
      redirect: 'error', // the credentials are meant for this one host
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    status = response.status;
    text = await readLimited(response);
  } catch {
    throw new ApiError(502, 'origin_unavailable', 'The origin did not answer. Try again in a moment.');
  }

  const payload = parseJson(text);
  if (status !== 200) throw refusalOf(status, ApiErrorDtoSchema.safeParse(payload).data?.error.code);
  const parsed = schema.safeParse(payload);
  if (!parsed.success) throw invalidResponse();
  return parsed.data;
}

function refusalOf(status: number, code: string | undefined): ApiError {
  // The origin knows its own review window, which may have opened before ours.
  if (status === 403 && code === 'review_window_active') {
    return new ApiError(403, 'review_window_active', 'Contact data is locked while the review window is open.');
  }
  if (status === 400) return new ApiError(400, 'origin_refused_request', 'The origin did not accept these settings.');
  return new ApiError(502, 'origin_error', 'The origin could not answer this request.');
}

const invalidResponse = () => new ApiError(502, 'invalid_origin_response', 'The origin sent an answer that does not follow the contract.');

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

async function readLimited(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new RangeError('response too large');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}
