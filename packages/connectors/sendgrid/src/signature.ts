import { createVerify } from 'node:crypto';
import { CLOCK_SKEW_MAX_S, SENDGRID_REPLAY_S } from '@waggle/contracts/constants';
import { parseP256PublicKey } from './public-key';

export const SENDGRID_SIGNATURE_HEADER = 'X-Twilio-Email-Event-Webhook-Signature';
export const SENDGRID_TIMESTAMP_HEADER = 'X-Twilio-Email-Event-Webhook-Timestamp';

// A DER signature over P-256 has at most 72 bytes, which is 96 characters.
const SIGNATURE_MAX_CHARS = 128;
const UNIX_SECONDS = /^\d{1,12}$/;

export interface SignedDelivery {
  publicKeyPem: string;
  signatureB64: string;
  /** The header value as received; the provider signs its bytes, not the number. */
  timestamp: string;
  rawBody: Uint8Array;
}

/**
 * ECDSA P-256 / SHA-256 over timestamp bytes || raw body bytes (V3 §4.4). Node verifies P-384 and secp256k1
 * under 'sha256' just as well, so parsing the stored key is the only step that enforces the curve.
 */
export function verifySendgridSignature({ publicKeyPem, signatureB64, timestamp, rawBody }: SignedDelivery): boolean {
  const key = parseP256PublicKey(publicKeyPem);
  const signature = decodeStrictBase64(signatureB64);
  if (key === null || signature === null) return false;
  try {
    return createVerify('sha256').update(timestamp, 'utf8').update(rawBody).verify({ key, dsaEncoding: 'der' }, signature);
  } catch {
    return false;
  }
}

/** The provider retries for up to a day, so the window is far wider in the past than in the future. */
export function isFreshTimestamp(value: string | null, now: Date): value is string {
  if (value === null || !UNIX_SECONDS.test(value)) return false;
  const ageSeconds = now.getTime() / 1000 - Number(value);
  return ageSeconds <= SENDGRID_REPLAY_S && ageSeconds >= -CLOCK_SKEW_MAX_S;
}

/** Buffer skips characters outside the alphabet; only a value that encodes back to itself was well formed. */
function decodeStrictBase64(value: string): Buffer | null {
  if (value.length === 0 || value.length > SIGNATURE_MAX_CHARS) return null;
  const bytes = Buffer.from(value, 'base64');
  return bytes.toString('base64') === value ? bytes : null;
}
