import { RESERVED_SLUGS } from '@waggle/contracts/constants';
import { generateRef7 } from '@waggle/contracts/ref-codec';
import { describe, expect, it } from 'vitest';
import { assertBindingCode, assertCodeFormat } from './binding-code';

const DEDICATED = { isShared: false, orgSlug: 'summit-co' };
const SHARED = { isShared: true, orgSlug: 'summit-co' };
const INVALID = expect.objectContaining({ name: 'EdgePublishError', code: 'invalid_code' });

const refusal = (run: () => void): unknown => {
  try {
    run();
  } catch (error) {
    return error;
  }
  return null;
};

describe('a canonical ref7', () => {
  it.each(['7K3QXMT', '4M9TZCY', generateRef7()])('is valid without a prefix on every host: %s', (code) => {
    expect(refusal(() => assertBindingCode(code, DEDICATED))).toBeNull();
    expect(refusal(() => assertBindingCode(code, SHARED))).toBeNull();
  });

  it.each(['7K3QXMV', '7k3qxmt', 'ABCDEFG'])('is not %s', (code) => {
    expect(refusal(() => assertBindingCode(code, DEDICATED))).toEqual(INVALID);
  });
});

describe('an alias', () => {
  it.each(['launch', 'a', '2027', 'spring-fair_v2.1', 'a'.repeat(128), 'team/launch', 'summit-co/launch', 'abc-def', 'autumns'])(
    'may be %s on a dedicated host', (code) => {
      expect(refusal(() => assertBindingCode(code, DEDICATED))).toBeNull();
    },
  );

  it.each([
    '', 'Launch', 'spring fair', '-launch', '_launch', '.launch', '/launch', 'launch/', 'a/b/c', 'a//b', 'a.b/c', 'caf\u00e9', 'launch\n', 'a%2fb', 'a:b', 'a?b',
    'a'.repeat(129),
  ])('may never be %j', (code) => {
    expect(refusal(() => assertCodeFormat(code))).toEqual(INVALID);
    expect(refusal(() => assertBindingCode(code, DEDICATED))).toEqual(INVALID);
  });

  // Seven letters or digits, read as a person would type them: i and l as 1, o as 0.
  it.each(['abcdefg', '1234567', '7k3qxmv', 'tickets', 'million', 'ooooooo', 'illolli', 'program'])('may not read like a ref7: %s', (code) => {
    expect(refusal(() => assertCodeFormat(code))).toEqual(INVALID);
    expect(refusal(() => assertBindingCode(`summit-co/${code}`, SHARED))).toBeNull();
  });

  it.each(RESERVED_SLUGS)('may not start with the reserved segment %s', (segment) => {
    expect(refusal(() => assertCodeFormat(segment))).toEqual(INVALID);
    expect(refusal(() => assertCodeFormat(`${segment}/launch`))).toEqual(INVALID);
    expect(refusal(() => assertBindingCode(`${segment}/launch`, { isShared: true, orgSlug: segment }))).toEqual(INVALID);
  });

  it('may contain a reserved word that is not the first segment', () => {
    expect(refusal(() => assertBindingCode('summit-co/privacy', SHARED))).toBeNull();
    expect(refusal(() => assertBindingCode('apis', DEDICATED))).toBeNull();
  });

  it.each(['launch', 'other-co/launch', 'summit-company/launch', 'summit-co', 'summit-co-launch'])('needs the slug of its organization on a shared host: %s', (code) => {
    expect(refusal(() => assertBindingCode(code, DEDICATED))).toBeNull();
    expect(refusal(() => assertBindingCode(code, SHARED))).toEqual(INVALID);
  });
});
