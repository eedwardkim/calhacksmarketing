import { describe, expect, it } from 'vitest';
import { PortNotImplementedError, createUnimplementedPort } from './errors';
import type { RateLimitPort } from './ports';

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
