import { QR_MAX_HOST_LEN, QR_MAX_URL_LEN } from '@waggle/contracts/constants';
import jsQR from 'jsqr';
import { PNG } from 'pngjs';
import QRCode from 'qrcode';
import { describe, expect, it } from 'vitest';

// Proves the frozen pure JavaScript stack can do what L2's renderer needs, at the longest URL V3 allows.
const longest = `HTTPS://${'A'.repeat(QR_MAX_HOST_LEN - '.EXAMPLE.INVALID'.length)}.EXAMPLE.INVALID/7K3QXMT`;

describe('QR toolchain', () => {
  it('uses a test URL of exactly the maximum length', () => {
    expect(longest).toHaveLength(QR_MAX_URL_LEN);
  });

  it.each([['M', 1024], ['Q', 1024], ['M', 2048], ['Q', 2048]] as const)('round-trips ECC %s at %i px, integer-scaled and pure black on white', async (errorCorrectionLevel, sizePx) => {
    const modules = QRCode.create(longest, { errorCorrectionLevel }).modules.size + 8; // 4-module quiet zone
    const scale = Math.floor(sizePx / modules);
    const png = PNG.sync.read(await QRCode.toBuffer(longest, { errorCorrectionLevel, margin: 4, scale }));
    expect(png.width).toBe(modules * scale);
    const greys = new Set<number>();
    for (let i = 0; i < png.data.length; i += 4) greys.add(((png.data[i] ?? 0) << 16) | ((png.data[i + 1] ?? 0) << 8) | (png.data[i + 2] ?? 0));
    expect([...greys].sort((a, b) => a - b)).toEqual([0x000000, 0xffffff]);
    expect(jsQR(new Uint8ClampedArray(png.data), png.width, png.height)?.data).toBe(longest);
  });
});
