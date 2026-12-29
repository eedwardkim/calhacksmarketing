import { describe, expect, it } from 'vitest';
import { cookieName, devCookieName, isDevCookieAllowed, sha256Hex8 } from './cookies';

const ORG = '01940000-0000-7000-8000-000000000001';
const PROGRAM = '01940000-0000-7000-8000-000000000002';
const scope = { orgId: ORG, programId: PROGRAM };

describe('cookie names', () => {
  it('matches the golden org hash regardless of UUID casing', () => {
    expect(sha256Hex8(ORG)).toBe('e1fa9113');
    const lettered = '01940000-0000-7000-8000-00000000000a';
    expect(sha256Hex8(lettered.toUpperCase())).toBe(sha256Hex8(lettered));
    expect(() => sha256Hex8('not-a-uuid')).toThrow(RangeError);
  });

  it('scopes the name to org and program, not to the shared UUIDv7 prefix', () => {
    expect(cookieName(scope)).toBe(`__Host-w_e1fa9113_${sha256Hex8(PROGRAM)}_ref`);
    expect(cookieName({ orgId: PROGRAM, programId: ORG })).not.toBe(cookieName(scope));
    expect(cookieName(scope)).not.toContain('01940000');
  });

  it('offers the development name on localhost outside production only', () => {
    expect(devCookieName(scope, { nodeEnv: 'development', hostname: 'localhost' })).toBe(
      `w_dev_e1fa9113_${sha256Hex8(PROGRAM)}_ref`,
    );
    expect(isDevCookieAllowed({ nodeEnv: 'test', hostname: 'localhost' })).toBe(true);
    for (const context of [
      { nodeEnv: 'production', hostname: 'localhost' },
      { nodeEnv: 'development', hostname: '127.0.0.1' },
      { nodeEnv: 'development', hostname: 'localhost.example.invalid' },
    ] as const) {
      expect(devCookieName(scope, context)).toBeNull();
    }
  });
});
