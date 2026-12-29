import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { NEXT_URL_MAX_LEN } from './constants';
import { encodeNextParam, validateNextParam } from './next-url';

describe('validateNextParam', () => {
  it.each([
    '/',
    '/programs/1/links',
    '/apply?ref=7K3QXMT&tab=a%20b#top',
    '/caf\u00e9',
    '/%252Fexample.invalid',
    `/${'a'.repeat(NEXT_URL_MAX_LEN - 1)}`,
  ])('accepts %s after one encoding', (path) => {
    expect(validateNextParam(encodeNextParam(path))).toEqual({ ok: true, value: path });
  });

  it.each([
    [null, 'missing'],
    ['', 'missing'],
    ['%', 'malformed_encoding'],
    ['%2Fa%ZZ', 'malformed_encoding'],
    ['%2F%C3%28', 'malformed_encoding'],
    [`/${'a'.repeat(NEXT_URL_MAX_LEN)}`, 'too_long'],
    ['a'.repeat(100_000), 'too_long'],
    ['programs', 'not_root_relative'],
    ['https%3A%2F%2Fevil.example.invalid', 'not_root_relative'],
    ['%5C%5Cevil.example.invalid', 'not_root_relative'],
    ['//evil.example.invalid', 'double_slash'],
    ['%2F%2Fevil.example.invalid', 'double_slash'],
    ['/a//b', 'double_slash'],
    ['/%5Cevil.example.invalid', 'backslash'],
    ['/\\evil.example.invalid', 'backslash'],
    ['/a%3Ab', 'scheme'],
    ['/login?next=https:/evil', 'scheme'],
    ['/a%0D%0ASet-Cookie', 'control_character'],
    ['/%09/evil.example.invalid', 'control_character'],
    ['/a%00', 'control_character'],
    ['/a%7F', 'control_character'],
    ['/a%C2%85', 'control_character'],
  ])('rejects %s as %s', (raw, reason) => {
    expect(validateNextParam(raw)).toEqual({ ok: false, reason });
  });

  it('decodes only once', () => {
    expect(validateNextParam('%2F%252Fevil.example.invalid')).toEqual({ ok: true, value: '/%2Fevil.example.invalid' });
  });

  it('never accepts a value that leaves the origin', () => {
    const base = 'https://app.example.invalid';
    const piece = fc.constantFrom('/', '\\', ':', '%2F', '%5C', '%09', '%0A', '.', '..', '@', 'https', 'evil.example.invalid', '?', '#');
    fc.assert(
      fc.property(fc.array(piece, { maxLength: 8 }), (pieces) => {
        const result = validateNextParam(pieces.join(''));
        return !result.ok || new URL(result.value, base).origin === base;
      }),
      { numRuns: 200 },
    );
  });
});
