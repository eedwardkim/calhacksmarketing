import type { ApiErrorDto } from '@waggle/contracts/dtos';
import { AuthGuardError, PortNotImplementedError } from '@waggle/contracts/errors';

/** An expected failure. `message` is shown to people, so keep it static and free of input or identifiers. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * The only way a route handler reports a failure. Unexpected errors become a generic 500 and only their
 * class is logged: driver messages can contain row values.
 */
export function toErrorResponse(error: unknown, requestId: string | null = null): Response {
  const known = normalize(error);
  const body: ApiErrorDto = { error: { code: known.code, message: known.message, request_id: requestId } };
  return Response.json(body, {
    status: known.status,
    headers: { ...known.headers, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}

function normalize(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  if (error instanceof AuthGuardError) return new ApiError(error.status, error.code, error.message);
  if (error instanceof PortNotImplementedError) return new ApiError(501, 'not_implemented', 'This feature is not available yet.');
  console.error(`[web] unhandled ${error instanceof Error ? error.name : typeof error}`);
  return new ApiError(500, 'internal_error', 'Something went wrong. Try again in a moment.');
}
