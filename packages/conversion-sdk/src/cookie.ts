import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import {
  COOKIE_MAX_BYTES,
  COOKIE_TTL_S,
  type CookieHostContext,
  cookieName,
  type CookieScope,
  devCookieName,
  type HmacKeyring,
  KidSchema,
} from '@waggle/contracts';
import { z } from 'zod';
import { equalConstantTime, fromBase64Url, toBase64Url } from './bytes';
import type { OriginProgramConfig } from './config';
import { activeKey, unixSeconds, verificationKey } from './keys';
import { type PendingRefs, PendingRefsSchema } from './slots';

// First-party cookie of V3 §3.3. It holds pending refs only: no user id and no personal data.

const EnvelopeSchema = z.strictObject({ v: z.literal(1), kid: KidSchema, ...PendingRefsSchema.shape });
const KidOnlySchema = z.object({ kid: KidSchema });

/** Serialized as base64url(JSON payload) "." base64url(HMAC-SHA256). */
export function sealCookie(pending: PendingRefs, scope: CookieScope, ring: HmacKeyring, now: Date): string {
  const { kid, key } = activeKey(ring, unixSeconds(now));
  // Parsing keeps unknown fields out. Three full slots stay below COOKIE_MAX_BYTES.
  const payload = toBase64Url(utf8ToBytes(JSON.stringify(EnvelopeSchema.parse({ ...pending, v: 1, kid }))));
  return `${payload}.${toBase64Url(computeMac(key, scope, payload))}`;
}

/** Null for anything that this program's own keys did not seal. `carried_by` is returned as it was stored. */
export function openCookie(value: string, scope: CookieScope, ring: HmacKeyring | undefined, now: Date): PendingRefs | null {
  if (value.length > COOKIE_MAX_BYTES) return null;
  const [payload = '', macText = '', ...rest] = value.split('.');
  const payloadBytes = fromBase64Url(payload);
  const mac = fromBase64Url(macText);
  if (rest.length > 0 || !payloadBytes || !mac) return null;

  // The kid must be read before the MAC can be checked. Until then it only selects one of our own keys.
  const claimed = parseJson(payloadBytes);
  const kid = KidOnlySchema.safeParse(claimed);
  const key = kid.success ? verificationKey(ring, kid.data.kid, unixSeconds(now)) : null;
  if (!key || !equalConstantTime(mac, computeMac(key, scope, payload))) return null;

  const envelope = EnvelopeSchema.safeParse(claimed);
  if (!envelope.success) return null;
  const { first, last_acq, nurture_last } = envelope.data;
  return { first, last_acq, nurture_last };
}

function parseJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  }
}

/** Org and program are part of the input, so a cookie copied to another program does not open there. */
function computeMac(key: Uint8Array, { orgId, programId }: CookieScope, payload: string): Uint8Array {
  return hmac(sha256, key, utf8ToBytes(`waggle.cookie.v1\0${orgId.toLowerCase()}\0${programId.toLowerCase()}\0${payload}`));
}

export interface CookieTarget {
  name: string;
  /** False only for plain-HTTP development on localhost, where a browser drops Secure cookies. */
  secure: boolean;
}

export function cookieTarget(scope: CookieScope, host: CookieHostContext): CookieTarget {
  const devName = devCookieName(scope, host);
  return devName === null ? { name: cookieName(scope), secure: true } : { name: devName, secure: false };
}

export function setCookieHeader(value: string, target: CookieTarget): string {
  return serializeCookie(value, target, COOKIE_TTL_S);
}

export function clearCookieHeader(target: CookieTarget): string {
  return serializeCookie('', target, 0);
}

/** No Domain attribute: the __Host- prefix forbids it, and a sibling subdomain must not read the cookie. */
function serializeCookie(value: string, { name, secure }: CookieTarget, maxAge: number): string {
  return `${name}=${value}; Path=/;${secure ? ' Secure;' : ''} HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
}

/** The raw value from a Cookie request header, or null. */
export function readCookie(header: string | null, name: string): string | null {
  const prefix = `${name}=`;
  const pair = (header ?? '')
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix));
  return pair?.slice(prefix.length) ?? null;
}

/** Global Privacy Control, sent by the browser on the visitor's behalf. */
export function sendsGpc(headers: Headers): boolean {
  return headers.get('Sec-GPC')?.trim() === '1';
}

/** Whether this program may set its cookie for this visitor (V3 §3.3). */
export function cookieAllowed(config: OriginProgramConfig, { gpc, consent }: { gpc: boolean; consent: boolean }): boolean {
  const { manifest, privacyMode, cookieMode } = config;
  if (privacyMode !== 'M2' || !manifest.supports_first_party_cookie || manifest.audience_age_policy === 'under_18_forced_m0') {
    return false;
  }
  return cookieMode === 'on' || (cookieMode === 'consent_gated' && consent && !gpc);
}
