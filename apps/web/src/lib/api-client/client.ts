import { ApiErrorDtoSchema } from '@waggle/contracts/dtos';
import type { z } from 'zod';

/** `message` is the static copy of the server, which is written for people. */
export class ApiClientError extends Error {
  override name = 'ApiClientError';

  constructor(
    /** 0 when no answer arrived. */
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryAfterSec: number | null = null,
  ) {
    super(message);
  }
}

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
type QueryValue = string | number | null | undefined;

export interface CallOptions<T> {
  query?: Record<string, QueryValue>;
  body?: unknown;
  /** Checks the answer. Without one the caller gets the parsed JSON as it is. */
  schema?: z.ZodType<T>;
  signal?: AbortSignal;
}

export interface ApiClient {
  readonly orgId: string;
  call: <T = unknown>(method: Method, path: string, options?: CallOptions<T>) => Promise<T>;
  /** For answers that are not JSON, such as a CSV file. Failures are thrown like in `call`. */
  raw: (method: Method, path: string, options?: Omit<CallOptions<never>, 'schema'>) => Promise<Response>;
  /** Same-origin URL with the organization in it, for links and images. */
  url: (path: string, query?: Record<string, QueryValue>) => string;
}

/**
 * Names the organization twice on every call: the settings and audit routes only read `?org_id=`, the
 * others prefer the header. Both have to agree for people who belong to several organizations.
 */
export function createApiClient(orgId: string, send: typeof fetch = (input, init) => fetch(input, init)): ApiClient {
  const url = (path: string, query: Record<string, QueryValue> = {}): string => {
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries({ ...query, org_id: orgId })) {
      if (value !== null && value !== undefined && value !== '') params.set(name, String(value));
    }
    return `${path}?${params}`;
  };

  const raw: ApiClient['raw'] = async (method, path, { query, body, signal } = {}) => {
    const headers: Record<string, string> = { 'x-waggle-org-id': orgId };
    if (body !== undefined) headers['content-type'] = 'application/json';
    let response: Response;
    try {
      response = await send(url(path, query), {
        method, headers, signal, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store', credentials: 'same-origin',
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new ApiClientError(0, 'network_error', 'The server did not answer. Check your connection and try again.');
    }
    if (response.ok) return response;
    const failure = ApiErrorDtoSchema.safeParse(await response.json().catch(() => null)).data?.error;
    const retryAfter = Number(response.headers.get('retry-after'));
    throw new ApiClientError(
      response.status,
      failure?.code ?? 'unexpected_answer',
      failure?.message ?? 'Something went wrong. Try again in a moment.',
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null,
    );
  };

  return {
    orgId,
    url,
    raw,
    async call<T>(method: Method, path: string, { schema, ...options }: CallOptions<T> = {}): Promise<T> {
      const response = await raw(method, path, options);
      if (response.status === 204) return undefined as T;
      const body: unknown = await response.json().catch(() => undefined);
      if (!schema) return body as T;
      const parsed = schema.safeParse(body);
      if (!parsed.success) throw new ApiClientError(response.status, 'unexpected_answer', 'The server sent an answer this page cannot read. Reload it.');
      return parsed.data;
    },
  };
}
