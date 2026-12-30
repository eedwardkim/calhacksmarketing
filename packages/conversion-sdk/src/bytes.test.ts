import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { equalConstantTime, fromBase64Url, toBase64Url } from './bytes';

describe('base64url', () => {
  it('uses the URL alphabet without padding', () => {
    expect(toBase64Url(Uint8Array.of(0xfb, 0xff))).toBe('-_8');
    expect(toBase64Url(new Uint8Array())).toBe('');
  });

  it('round-trips any bytes', () => {
    fc.assert(fc.property(fc.uint8Array({ maxLength: 80 }), (bytes) => {
      expect(fromBase64Url(toBase64Url(bytes))).toEqual(bytes);
    }));
  });

  it.each([
    ['padding', '-_8='],
    ['the standard alphabet', '+/8'],
    ['non-zero trailing bits', '-_9'],
    ['an impossible length', 'AAAAA'],
    ['white space', '-_8\n'],
    ['other characters', 'a.b'],
  ])('rejects %s', (_name, text) => {
    expect(fromBase64Url(text)).toBeNull();
  });
});

describe('equalConstantTime', () => {
  it('compares content and length', () => {
    const bytes = Uint8Array.of(1, 2, 3);
    expect(equalConstantTime(bytes, Uint8Array.of(1, 2, 3))).toBe(true);
    expect(equalConstantTime(bytes, Uint8Array.of(1, 2, 4))).toBe(false);
    expect(equalConstantTime(bytes, Uint8Array.of(1, 2))).toBe(false);
  });
});
