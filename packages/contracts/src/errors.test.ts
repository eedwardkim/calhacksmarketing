import { describe, expect, it } from 'vitest';
import { AuthGuardError, PortNotImplementedError, createUnimplementedPort } from './errors';
import type { RateLimitPort } from './ports';

describe('AuthGuardError', () => {
  it.each([
    ['unauthorized', 401],
    ['forbidden', 403],
    ['review_window_active', 403],
    ['step_up_required', 403],
  ] as const)('derives the status of %s', (code, status) => {
    const error = new AuthGuardError(code, 'Static copy');
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ name: 'AuthGuardError', code, status, message: 'Static copy' });
  });
});

describe('createUnimplementedPort', () => {
  const port = createUnimplementedPort<RateLimitPort>('RateLimitPort', 'L1');

  it('names the port, method and lane on the first call', () => {
    const call = () => port.consume(['org'].join(), 'export', 5, 60);
    expect(call).toThrow(PortNotImplementedError);
    expect(call).toThrow('RateLimitPort.consume is not implemented yet (owned by L1)');
  });

  it('can be awaited, inspected and serialized without throwing', async () => {
    await expect(Promise.resolve(port)).resolves.toBe(port);
    expect(Reflect.get(port, 'then')).toBeUndefined();
    expect(Reflect.get(port, Symbol.toPrimitive)).toBeUndefined();
    expect(JSON.stringify(port)).toBe('{}');
  });
});
