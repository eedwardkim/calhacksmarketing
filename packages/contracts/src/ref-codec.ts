import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import {
  CLOCK_SKEW_MAX_S,
  REF_ALPHABET,
  REF_EPOCH_UNIX_S,
  REF_SIG_BYTES,
  REF_TOTAL_CHARS,
  SIGNED_CLICK_TTL_S,
  SIGNED_CLICK_VER_HMAC,
} from './constants';
import type { MintSource, RefParseCode } from './enums';

// V3 §3.1. Byte layout: ver_src(1) kid(1) ts(4 BE) flags_cid(6 BE) mac(10).

const REF7_LEN = 7;
const SIG_LEN = 36;
const HEADER_LEN = 12;
const MAC_LEN = REF_SIG_BYTES - HEADER_LEN;
const PAD_MASK = 0x0f;
const MAX_REL_TS = 0xffff_ffff;
const NURTURE_BIT = 0x80;

const SIGNED_REF = /^[0-9A-HJKMNP-TV-Z]{7}\.[0-9A-HJKMNP-TV-Z]{36}$/;
const REF7 = /^[0-9A-HJKMNP-TV-Z]{7}$/;
const REF6 = /^[0-9A-HJKMNP-TV-Z]{6}$/;
const CLICK_ID = /^[0-7][0-9a-f]{11}$/;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const MINT_NIBBLE: Record<MintSource, number> = { edge: 0x1, origin: 0x2 };

export type RandomBytes = (length: number) => Uint8Array;

/** bare_ref_disabled is a program policy decision, so the codec itself never returns it. */
export type SignedRefErrorCode = Exclude<RefParseCode, 'ok' | 'bare_ref_disabled'>;

export interface SignedRefFields {
  ref7: string;
  clickId: string;
  isNurture: boolean;
  mintedAtUnix: number;
  kid: number;
  mintSource: MintSource;
}

export type SignedRefFailure = { ok: false; code: SignedRefErrorCode };
export type SignedRefResult = ({ ok: true } & SignedRefFields) | SignedRefFailure;

export interface EncodeSignedRefInput {
  orgId: string;
  ref7: string;
  mintSource: MintSource;
  kid: number;
  key: Uint8Array;
  tsUnix: number;
  isNurture: boolean;
  clickId: string;
}

export interface VerifySignedRefOptions {
  orgId: string;
  resolveKey: (mintSource: MintSource, kid: number) => Uint8Array | null | undefined;
  nowUnix: number;
  expectedMintSource?: MintSource;
}

// --- Bare refs

/** Human-typed lookup only: maps I/L to 1 and O to 0. Does not check the check character. */
export function normalizeBareRef7(input: string): string | null {
  // The ASCII test runs first because toUpperCase() maps some non-ASCII letters into the alphabet.
  if (!/^[0-9A-Za-z]{7}$/.test(input)) return null;
  const normalized = input.toUpperCase().replace(/[IL]/g, '1').replace(/O/g, '0');
  return REF7.test(normalized) ? normalized : null;
}

export function computeCheckChar(ref6: string): string {
  if (!REF6.test(ref6)) throw new RangeError('ref6 must be 6 Crockford Base32 characters');
  return REF_ALPHABET.charAt((32 - (luhnSum(ref6, 2) % 32)) % 32);
}

export function isValidRef7(ref7: string): boolean {
  return REF7.test(ref7) && luhnSum(ref7, 1) % 32 === 0;
}

export function generateRef7(randomBytes: RandomBytes = webCryptoRandomBytes): string {
  // 256 is a multiple of 32, so masking stays uniform.
  const ref6 = Array.from(randomBytes(6), (byte) => REF_ALPHABET.charAt(byte & 31)).join('');
  return ref6 + computeCheckChar(ref6);
}

/** 47-bit nonce as 12 lowercase hex characters. The top bit is reserved for is_nurture. */
export function generateClickId(randomBytes: RandomBytes = webCryptoRandomBytes): string {
  const bytes = Uint8Array.from(randomBytes(6));
  bytes[0] = (bytes[0] ?? 0) & ~NURTURE_BIT;
  return bytesToHex(bytes);
}

// --- Signed refs

export function encodeSignedRef(input: EncodeSignedRefInput): string {
  const relTs = input.tsUnix - REF_EPOCH_UNIX_S;
  if (!isValidRef7(input.ref7)) throw new RangeError('ref7 is invalid');
  if (!CLICK_ID.test(input.clickId)) throw new RangeError('clickId must be a 47-bit value in 12 lowercase hex chars');
  if (!Number.isInteger(input.kid) || input.kid < 0 || input.kid > 255) throw new RangeError('kid must be a uint8');
  if (!Number.isInteger(relTs) || relTs < 0 || relTs > MAX_REL_TS) throw new RangeError('tsUnix is out of range');
  if (input.key.length !== 32) throw new RangeError('key must be 32 bytes');

  const header = new Uint8Array(HEADER_LEN);
  header[0] = (SIGNED_CLICK_VER_HMAC << 4) | MINT_NIBBLE[input.mintSource];
  header[1] = input.kid;
  new DataView(header.buffer).setUint32(2, relTs, false);
  header.set(hexToBytes(input.clickId), 6);
  if (input.isNurture) header[6] = (header[6] ?? 0) | NURTURE_BIT;

  const mac = computeMac(input.key, input.orgId, input.ref7, header);
  return `${input.ref7}.${encodeBase32(concatBytes(header, mac))}`;
}

/** Structure checks only. A successful decode says nothing about authenticity. */
export function decodeSignedRef(ref: string): SignedRefResult {
  const parsed = parseSignedRef(ref);
  return parsed.ok ? { ok: true, ...parsed.fields } : parsed;
}

export function verifySignedRef(ref: string, options: VerifySignedRefOptions): SignedRefResult {
  const parsed = parseSignedRef(ref);
  if (!parsed.ok) return parsed;
  const { fields, header, mac } = parsed;

  if (options.expectedMintSource !== undefined && options.expectedMintSource !== fields.mintSource) {
    return failure('source_mismatch');
  }
  const key = options.resolveKey(fields.mintSource, fields.kid);
  if (!key) return failure('unknown_kid');
  if (!equalConstantTime(mac, computeMac(key, options.orgId, fields.ref7, header))) return failure('bad_mac');
  if (fields.mintedAtUnix > options.nowUnix + CLOCK_SKEW_MAX_S) return failure('future_timestamp');
  if (options.nowUnix - fields.mintedAtUnix > SIGNED_CLICK_TTL_S) return failure('expired');
  return { ok: true, ...fields };
}

type ParsedRef = { ok: true; fields: SignedRefFields; header: Uint8Array; mac: Uint8Array } | SignedRefFailure;

function parseSignedRef(ref: string): ParsedRef {
  if (ref.length !== REF_TOTAL_CHARS || !SIGNED_REF.test(ref)) return failure('malformed');
  const ref7 = ref.slice(0, REF7_LEN);
  const sig = ref.slice(REF7_LEN + 1);
  if (!isValidRef7(ref7)) return failure('bad_checksum');
  if ((REF_ALPHABET.indexOf(sig.charAt(SIG_LEN - 1)) & PAD_MASK) !== 0) return failure('non_zero_pad_bits');

  const bytes = decodeBase32(sig);
  const view = new DataView(bytes.buffer);
  const verSrc = view.getUint8(0);
  if (verSrc >> 4 !== SIGNED_CLICK_VER_HMAC) return failure('unsupported_ref_version');
  const mintSource = mintSourceOf(verSrc & 0x0f);
  if (mintSource === null) return failure('invalid_mint_source');

  const header = bytes.slice(0, HEADER_LEN);
  const clickBytes = header.slice(6);
  const top = view.getUint8(6);
  clickBytes[0] = top & ~NURTURE_BIT;
  return {
    ok: true,
    fields: {
      ref7,
      clickId: bytesToHex(clickBytes),
      isNurture: (top & NURTURE_BIT) !== 0,
      mintedAtUnix: view.getUint32(2, false) + REF_EPOCH_UNIX_S,
      kid: view.getUint8(1),
      mintSource,
    },
    header,
    mac: bytes.slice(HEADER_LEN),
  };
}

function computeMac(key: Uint8Array, orgId: string, ref7: string, header: Uint8Array): Uint8Array {
  if (!UUID.test(orgId)) throw new RangeError('orgId must be a UUID');
  const prefix = utf8ToBytes(`waggle.click.v1\0${orgId.toLowerCase()}\0${ref7}\0`);
  return hmac(sha256, key, concatBytes(prefix, header)).slice(0, MAC_LEN);
}

function mintSourceOf(nibble: number): MintSource | null {
  if (nibble === MINT_NIBBLE.edge) return 'edge';
  if (nibble === MINT_NIBBLE.origin) return 'origin';
  return null;
}

function failure(code: SignedRefErrorCode): SignedRefFailure {
  return { ok: false, code };
}

function luhnSum(chars: string, firstFactor: 1 | 2): number {
  let factor: number = firstFactor;
  let sum = 0;
  for (let i = chars.length - 1; i >= 0; i--) {
    const addend = factor * REF_ALPHABET.indexOf(chars.charAt(i));
    sum += Math.floor(addend / 32) + (addend % 32);
    factor = factor === 2 ? 1 : 2;
  }
  return sum;
}

function encodeBase32(bytes: Uint8Array): string {
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = ((buffer << 8) | byte) & 0xfff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += REF_ALPHABET.charAt((buffer >> bits) & 31);
    }
  }
  return bits > 0 ? out + REF_ALPHABET.charAt((buffer << (5 - bits)) & 31) : out;
}

function decodeBase32(chars: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(Math.floor((chars.length * 5) / 8));
  let buffer = 0;
  let bits = 0;
  let offset = 0;
  for (const char of chars) {
    buffer = ((buffer << 5) | REF_ALPHABET.indexOf(char)) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out[offset++] = (buffer >> bits) & 0xff;
    }
  }
  return out;
}

function equalConstantTime(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

function webCryptoRandomBytes(length: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length));
}
