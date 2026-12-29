// V3 §3.2 next= safety. This module has no imports so the Edge middleware bundle stays small.

// Mirrors NEXT_URL_MAX_LEN in constants.ts.
const MAX_LEN = 2048;
// One UTF-16 unit needs at most nine encoded characters, so longer input cannot decode to MAX_LEN or less.
const MAX_ENCODED_LEN = MAX_LEN * 9;

export type NextParamRejection =
  | 'missing'
  | 'too_long'
  | 'malformed_encoding'
  | 'not_root_relative'
  | 'double_slash'
  | 'backslash'
  | 'scheme'
  | 'control_character';

export type NextParamResult = { ok: true; value: string } | { ok: false; reason: NextParamRejection };

/**
 * `raw` must be the still-encoded query value. URLSearchParams.get() has already decoded once, and
 * decoding its result again would turn %252F into a slash.
 */
export function validateNextParam(raw: string | null | undefined): NextParamResult {
  if (raw === null || raw === undefined || raw === '') return reject('missing');
  if (raw.length > MAX_ENCODED_LEN) return reject('too_long');

  let value: string;
  try {
    value = decodeURIComponent(raw);
  } catch {
    return reject('malformed_encoding');
  }

  if (value.length > MAX_LEN) return reject('too_long');
  if (hasControlCharacter(value)) return reject('control_character');
  if (!value.startsWith('/')) return reject('not_root_relative');
  if (value.includes('//')) return reject('double_slash');
  if (value.includes('/\\')) return reject('backslash');
  if (value.includes(':')) return reject('scheme');
  return { ok: true, value };
}

/** Encodes exactly once. */
export function encodeNextParam(path: string): string {
  return encodeURIComponent(path);
}

function reject(reason: NextParamRejection): NextParamResult {
  return { ok: false, reason };
}

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}
