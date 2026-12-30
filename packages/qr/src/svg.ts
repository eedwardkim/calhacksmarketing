import { type QrMatrix, QUIET_ZONE } from './matrix';
import { decodePng, paintPng } from './png';

/** One module is one unit. Neighbouring dark modules of a row share a rectangle, so no hairline can show between them. */
export function paintSvg({ size, dark }: QrMatrix): string {
  const grid = size + 2 * QUIET_ZONE;
  let path = '';
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      const start = col;
      while (col < size && dark[row * size + col]) col++;
      if (col > start) path += `M${start + QUIET_ZONE} ${row + QUIET_ZONE}h${col - start}v1h-${col - start}z`;
    }
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${grid} ${grid}" shape-rendering="crispEdges">` +
    `<rect width="${grid}" height="${grid}" fill="#ffffff"/><path fill="#000000" d="${path}"/></svg>`
  );
}

const VERIFY_MODULE_PX = 8;

export function decodeSvg(file: Buffer): string | null {
  const matrix = readSvg(file.toString('latin1'));
  return matrix && decodePng(paintPng(matrix, (matrix.size + 2 * QUIET_ZONE) * VERIFY_MODULE_PX));
}

/** Accepts exactly what paintSvg prints: a script, a style or a changed attribute would not survive printing it again. */
function readSvg(svg: string): QrMatrix | null {
  const size = Number(/viewBox="0 0 (\d{2}) /.exec(svg)?.[1]) - 2 * QUIET_ZONE;
  if (!(size > 0)) return null;
  const dark = new Uint8Array(size * size);
  for (const [, x, y, width] of svg.matchAll(/M(\d{1,2}) (\d{1,2})h(\d{1,2})v/g)) {
    const start = (Number(y) - QUIET_ZONE) * size + Number(x) - QUIET_ZONE;
    dark.fill(1, start, start + Number(width));
  }
  const matrix = { size, dark };
  return paintSvg(matrix) === svg ? matrix : null;
}
