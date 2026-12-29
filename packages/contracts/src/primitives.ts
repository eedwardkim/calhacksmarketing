import { z } from 'zod';

// Shared field shorthands of V3 §4.1.

const HEX12 = /^[0-9a-f]{12}$/;
const UUID_V7_LOWER = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const UTC_MAX_MICROS = /:\d{2}(?:\.\d{1,6})?Z$/;
const UTC_HOUR = /T\d{2}:00:00Z$/;
// 43 significant characters are exactly 32 bytes. The two alphabets must not be mixed.
const BASE64_32_BYTES = /^(?:[A-Za-z0-9+/]{43}|[A-Za-z0-9_-]{43})=?$/;
const BASE64_64_BYTES = /^(?:[A-Za-z0-9+/]{86}|[A-Za-z0-9_-]{86})(?:==)?$/;

export const UuidSchema = z.uuid();
export const UuidV7Schema = z.string().regex(UUID_V7_LOWER);
export const Hex12Schema = z.string().regex(HEX12);
export const Sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/);

/** RFC 3339 with an explicit offset. Naive timestamps are rejected. */
export const Iso8601Schema = z.iso.datetime({ offset: true });
/** RFC 3339 in UTC with a trailing Z and at most microsecond precision. */
export const Iso8601UtcSchema = z.iso.datetime().regex(UTC_MAX_MICROS);
export const Iso8601UtcHourSchema = z.iso.datetime().regex(UTC_HOUR);
export const CalendarDaySchema = z.iso.date();

export const IanaTimezoneSchema = z.string().refine(isIanaTimezone, { message: 'invalid_timezone' });

export const CountSchema = z.int().nonnegative();
export const CentsSchema = z.int().nonnegative();
export const CurrencySchema = z.string().regex(/^[A-Z]{3}$/);

export const KidSchema = z.int().min(0).max(255);
export const Key32B64Schema = z.string().regex(BASE64_32_BYTES);
export const Signature64B64Schema = z.string().regex(BASE64_64_BYTES);

/** Redirect targets: https, no userinfo and only the default port (§8.5). */
export const HttpsUrlSchema = z.string().max(2048).refine(isPlainHttpsUrl, { message: 'invalid_https_url' });

export const Ref7Schema = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{7}$/);

/** Decodes a value accepted by Key32B64Schema, in either base64 alphabet. */
export function decodeKey32(b64: string): Uint8Array {
  if (!BASE64_32_BYTES.test(b64)) throw new RangeError('expected 32 bytes of base64');
  const binary = atob(b64.replace(/=$/, '').replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

function isIanaTimezone(value: string): boolean {
  // Intl also accepts bare offsets such as "+05:00", which carry no DST rules.
  if (!/^[A-Za-z]/.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function isPlainHttpsUrl(value: string): boolean {
  // The URL parser strips tabs and newlines silently, so check the raw text first.
  if (hasControlChar(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === 'https:' && url.username === '' && url.password === '' && url.port === '';
}
