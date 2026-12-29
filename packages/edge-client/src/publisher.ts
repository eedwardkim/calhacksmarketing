import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import type { WebEnv } from '@waggle/contracts/env';
import {
  EdgeBindingKvValueSchema, EdgeHostKvValueSchema, kvBindingKey, kvHostKey, kvProgramStateKey, ProgramStateKvValueSchema, shouldWriteKv,
} from '@waggle/contracts/kv';
import type { EdgePublisherPort } from '@waggle/contracts/ports';
import { CountSchema } from '@waggle/contracts/primitives';
import { isValidRef7 } from '@waggle/contracts/ref-codec';
import { z } from 'zod';
import { assertCodeFormat } from './binding-code';
import { checkDestinationUrl } from './destination-url';
import { EdgePublishError, type EdgePublishErrorCode } from './errors';

export interface EdgePublisherPortDeps {
  env: Pick<WebEnv, 'CLOUDFLARE_ACCOUNT_ID' | 'CLOUDFLARE_API_TOKEN' | 'CLOUDFLARE_KV_NAMESPACE_ID'>;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<unknown>;
}

const API = 'https://api.cloudflare.com/client/v4';
const REQUEST_TIMEOUT_MS = 10_000;
const RETRY_DELAYS_MS = [300, 1200];

const VersionSchema = z.object({ v: CountSchema });
const WriteResultSchema = z.object({ success: z.literal(true) });

/** Writes the entries of V3 §3.5 through the Cloudflare REST API. The edge reads them, and nothing else does. */
export function createEdgePublisherPort({ env, fetch: send = fetch, sleep = delay }: EdgePublisherPortDeps): EdgePublisherPort {
  const namespace = [
    API, 'accounts', encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID), 'storage/kv/namespaces', encodeURIComponent(env.CLOUDFLARE_KV_NAMESPACE_ID), 'values',
  ].join('/');

  /** Null for a timeout or a network failure. The error itself is dropped, because it can name the URL. */
  async function attempt(key: string, body: string | null): Promise<{ status: number; text: string } | null> {
    const headers: Record<string, string> = { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` };
    if (body !== null) headers['Content-Type'] = 'text/plain;charset=UTF-8';
    try {
      const response = await send(`${namespace}/${encodeURIComponent(key)}`, {
        method: body === null ? 'GET' : 'PUT',
        headers,
        body,
        redirect: 'error',
        // Next.js patches fetch and may cache a GET, but the version check needs what is stored now.
        cache: 'no-store',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      return { status: response.status, text: await response.text() };
    } catch {
      return null;
    }
  }

  /** The body of a successful answer, or null when a read finds no entry. */
  async function request(key: string, body: string | null): Promise<string | null> {
    for (let retries = 0; ; retries++) {
      const answer = await attempt(key, body);
      if (answer !== null && answer.status >= 200 && answer.status < 300) return answer.text;
      if (answer?.status === 404 && body === null) return null;
      const isTransient = answer === null || answer.status === 429 || answer.status >= 500;
      const wait = RETRY_DELAYS_MS[retries];
      if (!isTransient || wait === undefined) throw new EdgePublishError('edge_unavailable');
      await sleep(wait);
    }
  }

  /** KV has no compare-and-set, so the version check narrows the race between two publishers but cannot close it. */
  async function write<T extends { v: number }>(key: string, value: T, isUnchanged?: (stored: unknown) => boolean): Promise<{ written: boolean }> {
    const stored = parseJson(await request(key, null));
    // An entry without a readable version is broken, and the edge ignores it, so it does not block a new one.
    const existing = VersionSchema.safeParse(stored).data;
    if (!shouldWriteKv(existing, value) || isUnchanged?.(stored)) return { written: false };
    const answer = parseJson(await request(key, JSON.stringify(value)));
    if (!WriteResultSchema.safeParse(answer).success) throw new EdgePublishError('edge_unavailable');
    return { written: true };
  }

  return {
    async publishHostMapping(hostname, host) {
      const value = parseValue(EdgeHostKvValueSchema, host);
      const key = keyOrThrow('invalid_value', () => kvHostKey(hostname));
      return write(key, value, (stored) => isSameExceptTime(EdgeHostKvValueSchema, stored, value));
    },

    async publishBinding(binding, hostId, codeNorm) {
      const value = parseValue(EdgeBindingKvValueSchema, binding);
      Object.values(value.schedule).forEach((target) => assertSafeUrl(target.destination_url));
      assertSafeUrl(value.fallback_url);
      if (!isValidRef7(value.ref_code) || (isValidRef7(codeNorm) && codeNorm !== value.ref_code)) throw new EdgePublishError('invalid_code');
      assertCodeFormat(codeNorm);
      return write(keyOrThrow('invalid_code', () => kvBindingKey(hostId, codeNorm)), value);
    },

    async publishProgramState(programId, state) {
      const value = parseValue(ProgramStateKvValueSchema, state);
      assertSafeUrl(value.fallback_url);
      return write(kvProgramStateKey(programId), value, (stored) => isSameExceptTime(ProgramStateKvValueSchema, stored, value));
    },
  };
}

const URL_FIELDS: ReadonlySet<unknown> = new Set(['destination_url', 'fallback_url']);

function parseValue<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  // The contract refuses some URLs itself, such as http:, and the caller should see one code for all of them.
  throw new EdgePublishError(parsed.error.issues.every((issue) => URL_FIELDS.has(issue.path.at(-1))) ? 'unsafe_url' : 'invalid_value');
}

function assertSafeUrl(url: string | null): void {
  if (url !== null && !checkDestinationUrl(url).ok) throw new EdgePublishError('unsafe_url');
}

function keyOrThrow(code: EdgePublishErrorCode, build: () => string): string {
  try {
    return build();
  } catch {
    throw new EdgePublishError(code);
  }
}

/**
 * The version of a host or a program state is the time of publishing, so it always rises. KV takes about
 * one write per second and key, and publishing many links of one program must not use that up.
 */
function isSameExceptTime<T extends { v: number }>(schema: z.ZodType<T>, stored: unknown, value: T): boolean {
  const timeless = (entry: T) => ({ ...entry, v: 0, updated_at: '' });
  const parsed = schema.safeParse(stored);
  return parsed.success && isDeepStrictEqual(timeless(parsed.data), timeless(value));
}

function parseJson(text: string | null): unknown {
  if (text === null) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
