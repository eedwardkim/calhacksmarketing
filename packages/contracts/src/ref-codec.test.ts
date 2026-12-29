import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import vectors from '../../../infra/fixtures/golden/ref-vectors.json';
import { REF_ALPHABET, REF_EPOCH_UNIX_S, SIGNED_CLICK_TTL_S } from './constants';
import { MintSourceSchema, REF_PARSE_CODES } from './enums';
import type { MintSource } from './enums';
import {
  computeCheckChar,
  decodeSignedRef,
  encodeSignedRef,
  generateClickId,
  generateRef7,
  isValidRef7,
  normalizeBareRef7,
  verifySignedRef,
} from './ref-codec';
import type { SignedRefResult, VerifySignedRefOptions } from './ref-codec';

const RUNS = { numRuns: 200 };
const OTHER_ORG = '01940000-0000-7000-8000-000000000002';

const hex = (value: string) => Uint8Array.from(value.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
const KEYS: Record<MintSource, Uint8Array> = {
  edge: hex(vectors.test_edge_key_hex),
  origin: hex(vectors.test_origin_key_hex),
};

function vector(name: string) {
  const found = vectors.vectors.find((v) => v.name === name);
  if (!found) throw new Error(`missing vector ${name}`);
  return { ...found, mint_source: MintSourceSchema.parse(found.mint_source) };
}
const V1 = vector('V1_EDGE');
const V2 = vector('V2_NURTURE');
const V3 = vector('V3_ORIGIN');

const options: VerifySignedRefOptions = {
  orgId: vectors.org_id,
  resolveKey: (source, kid) => (kid === vectors.kid ? KEYS[source] : null),
  nowUnix: vectors.ts_unix,
};
const verify = (ref: string, overrides: Partial<VerifySignedRefOptions> = {}) =>
  verifySignedRef(ref, { ...options, ...overrides });
const codeOf = (result: SignedRefResult) => (result.ok ? 'ok' : result.code);

/** Replaces one character of the 36-character signature part. */
function withSigChar(ref: string, index: number, char: string): string {
  const at = 8 + index;
  return ref.slice(0, at) + char + ref.slice(at + 1);
}

const arbRef7 = fc
  .array(fc.constantFrom(...REF_ALPHABET), { minLength: 6, maxLength: 6 })
  .map((chars) => chars.join(''))
  .map((ref6) => ref6 + computeCheckChar(ref6));

describe('bare ref7', () => {
  it('matches the golden check character', () => {
    expect(vectors.marker).toBe('TEST_ONLY_DO_NOT_USE');
    expect(vectors.ref6 + computeCheckChar(vectors.ref6)).toBe(vectors.ref7);
    expect(isValidRef7(vectors.ref7)).toBe(true);
    expect(isValidRef7('7K3QXM0')).toBe(false);
  });

  it('detects every single-character substitution', () => {
    fc.assert(
      fc.property(arbRef7, fc.nat(6), fc.constantFrom(...REF_ALPHABET), (ref7, index, char) => {
        fc.pre(ref7[index] !== char);
        return !isValidRef7(ref7.slice(0, index) + char + ref7.slice(index + 1));
      }),
      RUNS,
    );
    for (let index = 0; index < 7; index++) {
      for (const char of REF_ALPHABET) {
        const candidate = vectors.ref7.slice(0, index) + char + vectors.ref7.slice(index + 1);
        expect(isValidRef7(candidate)).toBe(candidate === vectors.ref7);
      }
    }
  });

  it('normalizes human typing and rejects what it cannot map', () => {
    expect(normalizeBareRef7('7k3qxmt')).toBe('7K3QXMT');
    expect(normalizeBareRef7('iLoO0l1')).toBe('1100011');
    expect(normalizeBareRef7('7K3QXMU')).toBeNull();
    expect(normalizeBareRef7('7K3QXM')).toBeNull();
    expect(normalizeBareRef7('7K3QXMT ')).toBeNull();
    expect(normalizeBareRef7('7K3QXM\u0131')).toBeNull();
  });

  it('generates valid codes and 47-bit click ids', () => {
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 6, maxLength: 6 }), (bytes) => {
        expect(isValidRef7(generateRef7(() => bytes))).toBe(true);
        expect(generateClickId(() => bytes)).toMatch(/^[0-7][0-9a-f]{11}$/);
      }),
      RUNS,
    );
    expect(isValidRef7(generateRef7())).toBe(true);
    expect(generateClickId()).not.toBe(generateClickId());
  });
});

describe('golden signed refs', () => {
  it.each([V1, V2, V3])('encodes, decodes and verifies $name byte for byte', (v) => {
    const encoded = encodeSignedRef({
      orgId: vectors.org_id,
      ref7: vectors.ref7,
      mintSource: v.mint_source,
      kid: vectors.kid,
      key: KEYS[v.mint_source],
      tsUnix: vectors.ts_unix,
      isNurture: v.is_nurture,
      clickId: vectors.click_id,
    });
    const fields = {
      ok: true,
      ref7: vectors.ref7,
      clickId: vectors.click_id,
      isNurture: v.is_nurture,
      mintedAtUnix: vectors.ts_unix,
      kid: vectors.kid,
      mintSource: v.mint_source,
    };
    expect(encoded).toBe(v.signed_ref);
    expect(encoded).toHaveLength(44);
    expect(decodeSignedRef(encoded)).toEqual(fields);
    expect(verify(encoded)).toEqual(fields);
    expect(vectors.ts_unix - REF_EPOCH_UNIX_S).toBe(vectors.ts_rel);
  });

  it.each(vectors.rejections)('rejects $name', ({ signed_ref, code }) => {
    expect(codeOf(decodeSignedRef(signed_ref))).toBe(code);
    expect(codeOf(verify(signed_ref))).toBe(code);
  });
});

describe('parse codes', () => {
  const VER_2 = withSigChar(V1.signed_ref, 0, '4');
  const MINT_SOURCE_3 = withSigChar(V1.signed_ref, 1, 'C');

  const cases: [string, SignedRefResult][] = [
    ['ok', verify(V1.signed_ref)],
    ['malformed', verify(V1.signed_ref.toLowerCase())],
    ['bad_checksum', verify(V1.signed_ref.replace('7K3QXMT', '7K3QXM0'))],
    ['non_zero_pad_bits', verify(withSigChar(V1.signed_ref, 35, 'H'))],
    ['unsupported_ref_version', verify(VER_2)],
    ['invalid_mint_source', verify(MINT_SOURCE_3)],
    ['source_mismatch', verify(V1.signed_ref, { expectedMintSource: 'origin' })],
    ['unknown_kid', verify(V1.signed_ref, { resolveKey: () => null })],
    ['bad_mac', verify(V1.signed_ref, { orgId: OTHER_ORG })],
    ['future_timestamp', verify(V1.signed_ref, { nowUnix: vectors.ts_unix - 301 })],
    ['expired', verify(V1.signed_ref, { nowUnix: vectors.ts_unix + SIGNED_CLICK_TTL_S + 1 })],
  ];

  it.each(cases)('reports %s', (code, result) => {
    expect(codeOf(result)).toBe(code);
  });

  it('reaches every code except bare_ref_disabled, which is program policy and not a codec result', () => {
    const reached = new Set(cases.map(([code]) => code));
    expect(REF_PARSE_CODES.filter((code) => !reached.has(code))).toEqual(['bare_ref_disabled']);
  });

  it('reports the earliest failure when several apply', () => {
    const badPad = (ref: string) => withSigChar(ref, 35, 'H');
    expect(codeOf(verify(badPad(VER_2.replace('7K3QXMT', '7K3QXM0'))))).toBe('bad_checksum');
    expect(codeOf(verify(badPad(VER_2)))).toBe('non_zero_pad_bits');
    expect(codeOf(verify(withSigChar(VER_2, 1, 'C')))).toBe('unsupported_ref_version');
    expect(codeOf(verify(V1.signed_ref, { expectedMintSource: 'origin', resolveKey: () => null }))).toBe('source_mismatch');
    expect(codeOf(verify(V1.signed_ref, { orgId: OTHER_ORG, nowUnix: 0 }))).toBe('bad_mac');
  });

  it('rejects non-canonical input, including retired token formats', () => {
    const retiredTokens = [['a', 'tk'].join(''), ['m1', 'switch'].join('_')];
    const inputs = [
      '',
      '7K3QXMT',
      `${V1.signed_ref}G`,
      ` ${V1.signed_ref.slice(1)}`,
      V1.signed_ref.replace('.', '~'),
      ...['I', 'L', 'O', 'U', '='].map((char) => withSigChar(V1.signed_ref, 5, char)),
      ...retiredTokens,
    ];
    for (const input of inputs) expect(codeOf(decodeSignedRef(input))).toBe('malformed');
  });
});

describe('verification boundaries', () => {
  it('accepts exactly 60 days of age and 300 seconds of future skew', () => {
    expect(verify(V1.signed_ref, { nowUnix: vectors.ts_unix + SIGNED_CLICK_TTL_S }).ok).toBe(true);
    expect(verify(V1.signed_ref, { nowUnix: vectors.ts_unix - 300 }).ok).toBe(true);
  });

  it('separates orgs and mint sources', () => {
    expect(codeOf(verify(V3.signed_ref, { orgId: OTHER_ORG }))).toBe('bad_mac');
    expect(codeOf(verify(V1.signed_ref, { resolveKey: () => KEYS.origin }))).toBe('bad_mac');
    expect(codeOf(verify(V3.signed_ref, { resolveKey: () => KEYS.edge }))).toBe('bad_mac');
    expect(verify(V1.signed_ref, { orgId: vectors.org_id.toUpperCase() }).ok).toBe(true);
  });

  it('rejects a flipped nurture bit', () => {
    const flipped = withSigChar(V1.signed_ref, 9, '2');
    expect(decodeSignedRef(flipped)).toMatchObject({ ok: true, isNurture: true, clickId: vectors.click_id });
    expect(codeOf(verify(flipped))).toBe('bad_mac');
  });

  const arbInput = fc.record({
    ref7: arbRef7,
    mintSource: fc.constantFrom<MintSource>('edge', 'origin'),
    kid: fc.nat(255),
    key: fc.uint8Array({ minLength: 32, maxLength: 32 }),
    tsUnix: fc.integer({ min: REF_EPOCH_UNIX_S, max: REF_EPOCH_UNIX_S + 0xffff_ffff }),
    isNurture: fc.boolean(),
    clickId: fc.uint8Array({ minLength: 6, maxLength: 6 }).map((bytes) => generateClickId(() => bytes)),
  });

  it('round-trips any valid input', () => {
    fc.assert(
      fc.property(arbInput, (input) => {
        const ref = encodeSignedRef({ ...input, orgId: vectors.org_id });
        const { key, tsUnix, ...fields } = input;
        expect(ref).toHaveLength(44);
        expect(
          verifySignedRef(ref, { orgId: vectors.org_id, resolveKey: () => key, nowUnix: tsUnix }),
        ).toEqual({ ok: true, ...fields, mintedAtUnix: tsUnix });
      }),
      RUNS,
    );
  });

  it('never verifies a ref with one altered character', () => {
    fc.assert(
      fc.property(arbInput, fc.nat(43), fc.constantFrom(...REF_ALPHABET), (input, index, char) => {
        const ref = encodeSignedRef({ ...input, orgId: vectors.org_id });
        fc.pre(ref[index] !== char);
        const altered = ref.slice(0, index) + char + ref.slice(index + 1);
        const resolveKey = (source: MintSource, kid: number) =>
          source === input.mintSource && kid === input.kid ? input.key : null;
        return !verifySignedRef(altered, { orgId: vectors.org_id, resolveKey, nowUnix: input.tsUnix }).ok;
      }),
      RUNS,
    );
  });

  it('refuses to encode invalid input', () => {
    const valid = {
      orgId: vectors.org_id,
      ref7: vectors.ref7,
      mintSource: 'edge' as const,
      kid: 1,
      key: KEYS.edge,
      tsUnix: vectors.ts_unix,
      isNurture: false,
      clickId: vectors.click_id,
    };
    for (const invalid of [
      { ref7: '7K3QXM0' },
      { kid: 256 },
      { tsUnix: REF_EPOCH_UNIX_S - 1 },
      { clickId: '810203040506' },
      { key: new Uint8Array(16) },
      { orgId: 'org' },
    ]) {
      expect(() => encodeSignedRef({ ...valid, ...invalid })).toThrow(RangeError);
    }
  });
});
