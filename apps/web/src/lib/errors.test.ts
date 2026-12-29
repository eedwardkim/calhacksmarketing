import { ApiErrorDtoSchema } from '@waggle/contracts/dtos';
import { AuthGuardError, PortNotImplementedError } from '@waggle/contracts/errors';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, toErrorResponse } from './errors';

afterEach(() => vi.restoreAllMocks());

async function read(error: unknown, requestId?: string) {
  const response = toErrorResponse(error, requestId);
  return { status: response.status, headers: response.headers, body: ApiErrorDtoSchema.parse(await response.json()) };
}

describe('toErrorResponse', () => {
  it.each([
    ['unauthorized', 401],
    ['forbidden', 403],
    ['review_window_active', 403],
    ['step_up_required', 403],
  ] as const)('maps the auth failure %s to %i instead of a 500', async (code, status) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const response = await read(new AuthGuardError(code, 'Static copy'), 'req-1');
    expect(response.status).toBe(status);
    expect(response.body).toEqual({ error: { code, message: 'Static copy', request_id: 'req-1' } });
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(log).not.toHaveBeenCalled();
  });

  it('keeps the status, code and headers of an ApiError', async () => {
    const response = await read(new ApiError(429, 'rate_limited', 'Slow down', { 'Retry-After': '5' }));
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('5');
    expect(response.body).toEqual({ error: { code: 'rate_limited', message: 'Slow down', request_id: null } });
  });

  it('reports a port that has not shipped as 501', async () => {
    const response = await read(new PortNotImplementedError('AuthGuardPort', 'requireSession', 'L1'));
    expect(response.status).toBe(501);
    expect(response.body.error.code).toBe('not_implemented');
  });

  it('hides the message of an unexpected error from the client and from the log', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // Looks like an AuthGuardError but is not one, so its text is not trusted.
    const lookalike = Object.assign(new Error('row value 42'), { status: 403, code: 'forbidden' });
    const response = await read(lookalike);
    expect(response.status).toBe(500);
    expect(response.body.error.code).toBe('internal_error');
    expect(JSON.stringify([response.body, log.mock.calls])).not.toContain('row value 42');
  });
});
