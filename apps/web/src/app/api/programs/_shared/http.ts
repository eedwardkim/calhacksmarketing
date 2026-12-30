import type { AuthGuardPort } from '@waggle/contracts/ports';
import type { Database } from '@waggle/db';
import type { Kysely } from 'kysely';
import type { z } from 'zod';
import { getContainer } from '../../../../lib/container';
import { getWebEnv } from '../../../../lib/env';
import { ApiError, toErrorResponse } from '../../../../lib/errors';
import { assertSameOrigin } from '../../../../lib/same-origin';
import { translateDbError } from './db-errors';

// Shared by every L3 route. Relative imports on purpose: the unit and db test projects have no '@/' alias.

export interface RouteDeps {
  db: Kysely<Database>;
  authGuard: AuthGuardPort;
  /** Only tests set it. The container has none, and then BETTER_AUTH_URL names the app. */
  appOrigin?: string;
}

const READ_METHODS = new Set(['GET', 'HEAD']);

export interface RouteContext<P> {
  params: Promise<P>;
}
export type RouteHandler<P> = (request: Request, context: RouteContext<P>) => Promise<Response>;
export type ItemParams = { id: string };

const MAX_BODY_BYTES = 65_536;

/** Tests inject their dependencies. Production resolves the container per request, so a build needs no env. */
export function route<D extends RouteDeps, P = ItemParams>(
  injected: D | undefined,
  run: (request: Request, deps: D, params: P) => Promise<Response>,
): RouteHandler<P> {
  return async (request, context) => {
    try {
      // WebContainer has every port a route may ask for, and D only ever names a subset of them.
      const deps = injected ?? (getContainer() as RouteDeps as D);
      if (!READ_METHODS.has(request.method)) assertSameOrigin(request, deps.appOrigin ?? getWebEnv().BETTER_AUTH_URL);
      return await run(request, deps, await context.params);
    } catch (error) {
      return toErrorResponse(translateDbError(error));
    }
  };
}

export function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}

export const noContent = (headers: Record<string, string> = {}): Response =>
  new Response(null, { status: 204, headers: { ...headers, 'Cache-Control': 'no-store' } });

export async function readBody<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  // A cross-site form post cannot send this type without a CORS preflight.
  if (!/^application\/json\s*(?:;|$)/i.test(request.headers.get('content-type') ?? '')) {
    throw new ApiError(415, 'unsupported_media_type', 'Send the request body as application/json.');
  }
  const text = await readLimitedText(request);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new ApiError(400, 'invalid_json', 'The request body is not valid JSON.');
  }
  return parse(body, schema);
}

/** Stops reading at the limit, whatever Content-Length claims. */
async function readLimitedText(request: Request): Promise<string> {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new ApiError(413, 'payload_too_large', 'The request body is too large.');
    }
    text += decoder.decode(value, { stream: true });
  }
}

export function readQuery<T>(request: Request, schema: z.ZodType<T>): T {
  return parse(Object.fromEntries(new URL(request.url).searchParams), schema);
}

function parse<T>(input: unknown, schema: z.ZodType<T>): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  // Only our own field names reach the client; an unknown key or a record key would echo input.
  const path = result.error.issues[0]?.path[0];
  const known = 'shape' in schema && typeof path === 'string' && Object.hasOwn(schema.shape as object, path);
  throw new ApiError(400, 'invalid_request', known ? `The value of ${path} is not valid.` : 'The request is not valid.');
}

export const notFound = (): ApiError => new ApiError(404, 'not_found', 'This item does not exist or is not available to you.');

export const unprocessable = (code: string, message: string): ApiError => new ApiError(422, code, message);

export const conflict = (code: string, message: string): ApiError => new ApiError(409, code, message);

export function assertNotEmpty(patch: object): void {
  if (Object.keys(patch).length === 0) throw new ApiError(400, 'empty_patch', 'The request changes nothing.');
}
