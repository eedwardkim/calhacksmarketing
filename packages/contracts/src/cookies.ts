import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import type { NodeEnv } from './env';

// V3 §3.3 cookie names.

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export interface CookieScope {
  orgId: string;
  programId: string;
}

export interface CookieHostContext {
  nodeEnv: NodeEnv;
  hostname: string;
}

/** Hashes the UUID because the leading characters of a UUIDv7 are a timestamp and would collide. */
export function sha256Hex8(uuid: string): string {
  const normalized = uuid.toLowerCase();
  if (!UUID.test(normalized)) throw new RangeError('expected a UUID');
  return bytesToHex(sha256(utf8ToBytes(normalized))).slice(0, 8);
}

export function cookieName(scope: CookieScope): string {
  return `__Host-w_${scopeSuffix(scope)}`;
}

export function isDevCookieAllowed(context: CookieHostContext): boolean {
  return context.nodeEnv !== 'production' && context.hostname === 'localhost';
}

/** Name for plain-HTTP local development, or null wherever the __Host- cookie is mandatory. */
export function devCookieName(scope: CookieScope, context: CookieHostContext): string | null {
  return isDevCookieAllowed(context) ? `w_dev_${scopeSuffix(scope)}` : null;
}

function scopeSuffix({ orgId, programId }: CookieScope): string {
  return `${sha256Hex8(orgId)}_${sha256Hex8(programId)}_ref`;
}
