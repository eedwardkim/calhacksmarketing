import jsQR from 'jsqr';
import { PNG } from 'pngjs';
import { type QrMatrix, QUIET_ZONE } from './matrix';

const MAX_SIDE_PX = 4096;
const SIGNATURE_AND_IHDR = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const FIRST_CHUNK_AFTER_IHDR = 33;

/** Whole pixels per module (V3 §7.3). What is left over becomes extra white around the grid. */
export function paintPng({ size, dark }: QrMatrix, sizePx: number): Buffer {
  const gridModules = size + 2 * QUIET_ZONE;
  const modulePx = Math.floor(sizePx / gridModules);
  const pad = Math.floor((sizePx - modulePx * gridModules) / 2);
  const offset = (module: number) => pad + (QUIET_ZONE + module) * modulePx;

  const png = new PNG();
  png.width = png.height = sizePx;
  png.data = Buffer.alloc(sizePx * sizePx, 0xff);
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      if (!dark[row * size + col]) continue;
      for (let y = offset(row); y < offset(row + 1); y++) png.data.fill(0, y * sizePx + offset(col), y * sizePx + offset(col + 1));
    }
  }
  return PNG.sync.write(png, { colorType: 0, inputColorType: 0, inputHasAlpha: false });
}

export function decodePng(file: Buffer): string | null {
  if (!isBounded(file)) return null;
  const { data, width, height } = PNG.sync.read(file);
  const pixels = new Uint8ClampedArray(data.buffer, data.byteOffset, data.length);
  return jsQR(pixels, width, height, { inversionAttempts: 'dontInvert' })?.data ?? null;
}

/**
 * Whether decoding can only take a limited amount of memory. pngjs lets a second IHDR replace the first one,
 * and it inflates interlaced images without a limit, so neither may reach it.
 */
function isBounded(file: Buffer): boolean {
  if (file.length < FIRST_CHUNK_AFTER_IHDR || !file.subarray(0, SIGNATURE_AND_IHDR.length).equals(SIGNATURE_AND_IHDR)) return false;
  const [width, height, interlace] = [file.readUInt32BE(16), file.readUInt32BE(20), file.readUInt8(28)];
  if (width > MAX_SIDE_PX || height > MAX_SIDE_PX || interlace !== 0) return false;
  for (let chunk = FIRST_CHUNK_AFTER_IHDR; chunk + 8 <= file.length; chunk += file.readUInt32BE(chunk) + 12) {
    if (file.toString('latin1', chunk + 4, chunk + 8) === 'IHDR') return false;
  }
  return true;
}
