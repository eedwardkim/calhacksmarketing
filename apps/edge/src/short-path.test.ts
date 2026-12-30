import { decodeSignedRef } from '@waggle/contracts/ref-codec';
import { describe, expect, it } from 'vitest';
import { BAD_PAD, golden, REF7, V1_EDGE, V2_NURTURE, V3_ORIGIN } from '../test/fixtures';
import { parseShortPath, parseVia } from './short-path';

/** V1_EDGE with version nibble 2: the first body character carries the top five bits of byte 0. */
const VER_2 = V1_EDGE.replace('.24', '.44');

describe('golden vectors', () => {
  it.each([
    ['V1_EDGE', V1_EDGE, 'edge', false],
    ['V2_NURTURE', V2_NURTURE, 'edge', true],
    ['V3_ORIGIN', V3_ORIGIN, 'origin', false],
  ])('%s decodes as specified and reads as its bare code', (_name, ref, mintSource, isNurture) => {
    expect(decodeSignedRef(ref)).toMatchObject({ ok: true, ref7: REF7, clickId: golden.click_id, mintedAtUnix: golden.ts_unix, kid: golden.kid, mintSource, isNurture });
    expect(parseShortPath(`/${ref}`)).toEqual({ kind: 'code', code: REF7, signedRef: ref });
  });

  it.each([
    ['BAD_PAD', BAD_PAD, 'non_zero_pad_bits'],
    ['version 0x2', VER_2, 'unsupported_ref_version'],
    ['BAD_CHECKSUM', V1_EDGE.replace(REF7, '7K3QXM0'), 'bad_checksum'],
  ])('%s is a broken ref', (_name, text, reason) => {
    expect(parseShortPath(`/${text}`)).toEqual({ kind: 'broken_ref', text, reason });
  });
});

describe('parseShortPath', () => {
  it.each([
    ['/7K3QXMT', REF7],
    ['/7k3qxmt', REF7],
    ['/spring-fair', 'spring-fair'],
    ['/Org-One/Spring-Fair', 'org-one/spring-fair'],
    // An alias keeps its letters: only a bare ref7 folds I, L and O.
    ['/org-one/hello-lilo', 'org-one/hello-lilo'],
  ])('%s looks up %s', (path, code) => {
    expect(parseShortPath(path)).toEqual({ kind: 'code', code, signedRef: null });
  });

  it('folds I and L to 1 and O to 0 in a bare ref7', () => {
    const withDigits = '10ABCD';
    const valid = [...'0123456789ABCDEFGHJKMNPQRSTVWXYZ'].map((check) => withDigits + check).find((ref7) => parseShortPath(`/${ref7}`).kind === 'code');
    expect(valid).toBeDefined();
    for (const typed of [valid?.replace('10', 'IO'), valid?.replace('10', 'lo')]) {
      expect(parseShortPath(`/${typed}`)).toEqual({ kind: 'code', code: valid, signedRef: null });
    }
  });

  it('stops at a wrong check character', () => {
    expect(parseShortPath('/7K3QXM0')).toEqual({ kind: 'broken_ref', text: '7K3QXM0', reason: 'bad_checksum' });
  });

  it.each([
    '/', '/admin', '/API/v1', '/.well-known/x', '/robots.txt', '/favicon.ico', '/_next/static', '/v1', '/a/b/c', '//x', '/x/', '/a b', '/%2e%2e', '/someone@example.invalid', '/someone%40example.invalid', `/${'a'.repeat(129)}`,
  ])('%s cannot be a link', (path) => {
    expect(parseShortPath(path)).toEqual({ kind: 'none' });
  });
});

describe('parseVia', () => {
  it.each([
    [REF7, REF7],
    ['7k3qxmt', REF7],
    [V1_EDGE, V1_EDGE],
    [V3_ORIGIN, V3_ORIGIN],
  ])('keeps %s', (raw, via) => expect(parseVia(raw)).toBe(via));

  it.each([null, '', ' ', '7K3QXM0', BAD_PAD, VER_2, 'newsletter', 'a'.repeat(129), `${REF7} `, 'someone@example.invalid', '７K3QXMT'])('drops %s', (raw) => {
    expect(parseVia(raw)).toBeNull();
  });
});
