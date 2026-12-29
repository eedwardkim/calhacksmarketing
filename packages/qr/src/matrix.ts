import QRCode from 'qrcode';
import { assertCanonicalQrUrl } from './canonical-url';

export interface QrMatrix {
  /** Modules per side, without the quiet zone. */
  size: number;
  /** One byte per module, row by row; not zero means dark. */
  dark: Uint8Array;
}

/** Modules of white on every side. */
export const QUIET_ZONE = 4;

export function encodeQr(url: string, ecc: 'M' | 'Q'): QrMatrix {
  assertCanonicalQrUrl(url);
  // Left to itself the library mixes modes, for example numeric for a host with many digits.
  const { modules } = QRCode.create([{ data: url, mode: 'alphanumeric' }], { errorCorrectionLevel: ecc });
  return { size: modules.size, dark: modules.data };
}
