import { QR_MAX_HOST_LEN, QR_MAX_URL_LEN } from '@waggle/contracts/constants';
import { isValidRef7 } from '@waggle/contracts/ref-codec';

const MESSAGES = {
  too_long: 'the URL is too long for a QR code',
  not_canonical: 'a QR code can only hold a canonical short link',
};

export class QrInputError extends Error {
  constructor(readonly code: keyof typeof MESSAGES) {
    super(MESSAGES[code]);
    this.name = 'QrInputError';
  }
}

/** The only text a code may hold (V3 §7.3): uppercase, no port, no query, and a bare ref7 instead of an alias or a signed ref. */
const CANONICAL = /^HTTPS:\/\/(?:[0-9A-Z](?:[0-9A-Z-]{0,61}[0-9A-Z])?\.)+[0-9A-Z](?:[0-9A-Z-]{0,61}[0-9A-Z])?\/([0-9A-Z]{7})$/;

export function assertCanonicalQrUrl(url: string): void {
  if (url.length > QR_MAX_URL_LEN) throw new QrInputError('too_long');
  const ref7 = CANONICAL.exec(url)?.[1];
  if (ref7 === undefined || !isValidRef7(ref7)) throw new QrInputError('not_canonical');
}

export function canonicalQrUrl(hostname: string, ref7: string): string {
  if (hostname.length > QR_MAX_HOST_LEN) throw new QrInputError('too_long');
  // toUpperCase() turns some non-ASCII letters into ASCII ones, and the code would then name another host.
  if (!/^[\x21-\x7e]*$/.test(hostname + ref7)) throw new QrInputError('not_canonical');
  const url = `HTTPS://${hostname}/${ref7}`.toUpperCase();
  assertCanonicalQrUrl(url);
  return url;
}
