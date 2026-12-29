import type { QrRendererPort } from '@waggle/contracts/ports';
import { assertCanonicalQrUrl } from './canonical-url';
import { encodeQr } from './matrix';
import { decodePng, paintPng } from './png';
import { decodeSvg, paintSvg } from './svg';

export { canonicalQrUrl, QrInputError } from './canonical-url';

/** Pure JavaScript rendering and decoding (V3 §9.1), nothing to inject. */
export type QrRendererPortDeps = Readonly<Record<string, never>>;

/** Both renderers reject with QrInputError unless the text is what canonicalQrUrl returns. */
export function createQrRendererPort(_deps: QrRendererPortDeps = {}): QrRendererPort {
  return {
    renderSvg: async (url, ecc) => paintSvg(encodeQr(url, ecc)),
    renderPng: async (url, ecc, sizePx) => paintPng(encodeQr(url, ecc), sizePx),
    async verifyDecode(bytes, format, expected) {
      try {
        assertCanonicalQrUrl(expected);
        const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        return (format === 'svg' ? decodeSvg(file) : decodePng(file)) === expected;
      } catch {
        return false;
      }
    },
  };
}
