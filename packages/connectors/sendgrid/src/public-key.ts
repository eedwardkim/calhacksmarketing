import { createPublicKey, type KeyObject } from 'node:crypto';

const SINGLE_SPKI_BLOCK = /^\s*-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\s]+-----END PUBLIC KEY-----\s*$/;

/**
 * Checks the label itself because createPublicKey also accepts certificates and derives a public key from
 * a private one, which must never end up in readable settings.
 */
export function parseP256PublicKey(pem: unknown): KeyObject | null {
  if (typeof pem !== 'string' || !SINGLE_SPKI_BLOCK.test(pem)) return null;
  try {
    // OpenSSL does not find a label that is indented, as pasted text can be.
    const key = createPublicKey(pem.trim());
    return key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1' ? key : null;
  } catch {
    return null;
  }
}

export function isP256PublicKeyPem(pem: unknown): boolean {
  return parseP256PublicKey(pem) !== null;
}
