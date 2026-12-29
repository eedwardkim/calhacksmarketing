import jsQR from 'jsqr';
import { PNG } from 'pngjs';
import QRCode from 'qrcode';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQrRendererPort } from './index';

const SHORT = 'HTTPS://GO.EXAMPLE-ORG.INVALID/7K3QXMT';
const LONGEST = `HTTPS://${'A'.repeat(35)}.EXAMPLE.INVALID/7K3QXMT`;
const OTHER = 'HTTPS://GO.EXAMPLE-ORG.INVALID/4M9TZCY';
const SLOW = 30_000;

const { renderPng, renderSvg, verifyDecode } = createQrRendererPort();
const utf8 = (text: string) => new TextEncoder().encode(text);
const read = (png: Uint8Array) => PNG.sync.read(Buffer.from(png));
const scan = ({ data, width, height }: PNG) => jsQR(new Uint8ClampedArray(data), width, height);

afterEach(() => {
  vi.restoreAllMocks();
});

/** Every fact about a PNG that V3 §7.3 fixes, measured on its pixels. */
function measure(png: PNG) {
  const colors = new Set<number>();
  const box = { left: png.width, top: png.height, right: 0, bottom: 0 };
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const rgba = png.data.readUInt32BE((y * png.width + x) * 4);
      colors.add(rgba);
      if (rgba === 0xffffffff) continue;
      box.left = Math.min(box.left, x);
      box.top = Math.min(box.top, y);
      box.right = Math.max(box.right, x);
      box.bottom = Math.max(box.bottom, y);
    }
  }
  return { colors: [...colors].sort((a, b) => a - b), box };
}

describe('QR capacity (V3 §7.3)', () => {
  it.each([
    [38, 'Q', 3, SHORT],
    [67, 'Q', 4, LONGEST],
    [38, 'M', 2, SHORT],
    [67, 'M', 4, LONGEST],
  ] as const)('%i characters at ECC %s fit version %i', async (length, ecc, version, url) => {
    expect(url).toHaveLength(length);
    const modules = 17 + 4 * version;
    expect(await renderSvg(url, ecc)).toContain(`viewBox="0 0 ${modules + 8} ${modules + 8}"`);
  });
});

/** url, ECC, image size, modules per side, pixels per module, padding: worked out by hand from the formulas. */
const LAYOUTS = [
  [SHORT, 'M', 1024, 25, 31, 0],
  [SHORT, 'Q', 1024, 29, 27, 12],
  [SHORT, 'M', 2048, 25, 62, 1],
  [SHORT, 'Q', 2048, 29, 55, 6],
  [LONGEST, 'Q', 1024, 33, 24, 20],
  [LONGEST, 'Q', 2048, 33, 49, 19],
] as const;

describe.each(LAYOUTS)('renderPng(%s, %s, %i)', (url, ecc, sizePx, modules, modulePx, pad) => {
  it('scales by whole pixels, uses two opaque colours, keeps the quiet zone and scans', async () => {
    const bytes = await renderPng(url, ecc, sizePx);
    const png = read(bytes);
    expect([png.width, png.height]).toEqual([sizePx, sizePx]);

    const { colors, box } = measure(png);
    expect(colors).toEqual([0x000000ff, 0xffffffff]);
    // The three finder patterns touch the edges of the symbol, so its bounding box is the symbol.
    const start = pad + 4 * modulePx;
    const end = start + modules * modulePx - 1;
    expect(box).toEqual({ left: start, top: start, right: end, bottom: end });
    expect(sizePx - 1 - end).toBeGreaterThanOrEqual(4 * modulePx);

    const symbol = QRCode.create([{ data: url, mode: 'alphanumeric' }], { errorCorrectionLevel: ecc }).modules;
    let wrongPixels = 0;
    for (let y = 0; y < modules * modulePx; y++) {
      for (let x = 0; x < modules * modulePx; x++) {
        const isDark = png.data[((start + y) * sizePx + start + x) * 4] === 0;
        if (isDark !== Boolean(symbol.get(Math.floor(y / modulePx), Math.floor(x / modulePx)))) wrongPixels++;
      }
    }
    expect(wrongPixels).toBe(0);
    expect(await verifyDecode(bytes, 'png', url)).toBe(true);
  }, SLOW);
});

describe('renderSvg', () => {
  it.each([[SHORT, 'M'], [SHORT, 'Q'], [LONGEST, 'M'], [LONGEST, 'Q']] as const)('round-trips %s at ECC %s', async (url, ecc) => {
    expect(await verifyDecode(utf8(await renderSvg(url, ecc)), 'svg', url)).toBe(true);
  });

  it('prints a white square and one black path, and nothing that could run, load or leak', async () => {
    const svg = await renderSvg(SHORT, 'Q');
    expect(svg).toMatch(
      /^<svg xmlns="[^"]+" viewBox="0 0 37 37" shape-rendering="crispEdges"><rect width="37" height="37" fill="#ffffff"\/><path fill="#000000" d="(?:M\d+ \d+h\d+v1h-\d+z)+"\/><\/svg>$/,
    );
    expect(svg).not.toMatch(/script|style|text|href|url\(|INVALID|7K3QXMT/i);
    expect(await renderSvg(SHORT, 'Q')).toBe(svg);
  });

  it('draws the same modules as the PNG', async () => {
    const [svg, png] = [await renderSvg(SHORT, 'Q'), read(await renderPng(SHORT, 'Q', 1024))];
    const inSvg = [...svg.matchAll(/M(\d+) (\d+)h(\d+)/g)].flatMap(([, x, y, width]) =>
      Array.from({ length: Number(width) }, (_, i) => `${Number(x) + i},${y}`));
    const inPng: string[] = [];
    for (let y = 0; y < 37; y++) {
      for (let x = 0; x < 37; x++) if (png.data[((12 + y * 27) * 1024 + 12 + x * 27) * 4] === 0) inPng.push(`${x},${y}`);
    }
    expect(inSvg).toEqual(inPng);
  });
});

it('always uses alphanumeric mode, also where the library would switch to numeric', async () => {
  const url = 'HTTPS://A12345678901234567890.INVALID/7K3QXMT';
  expect(QRCode.create(url, { errorCorrectionLevel: 'Q' }).segments).not.toHaveLength(1);
  expect(scan(read(await renderPng(url, 'Q', 1024)))?.chunks).toEqual([{ type: 'alphanumeric', text: url }]);
});

const REFUSED = [
  ['nothing', '', 'not_canonical'],
  ['lowercase', SHORT.toLowerCase(), 'not_canonical'],
  ['a trailing slash', `${SHORT}/`, 'not_canonical'],
  ['a query string', `${SHORT}?A=1`, 'not_canonical'],
  ['a port', 'HTTPS://GO.EXAMPLE.INVALID:443/7K3QXMT', 'not_canonical'],
  ['http', 'HTTP://GO.EXAMPLE.INVALID/7K3QXMT', 'not_canonical'],
  ['a single-label host', 'HTTPS://LOCALHOST/7K3QXMT', 'not_canonical'],
  ['a wrong check character', 'HTTPS://GO.EXAMPLE.INVALID/7K3QXMV', 'not_canonical'],
  ['an alias', 'HTTPS://GO.EXAMPLE.INVALID/ORG/FLYER', 'not_canonical'],
  ['a signed ref', `HTTPS://A.INVALID/7K3QXMT.${'0'.repeat(36)}`, 'not_canonical'],
  ['the unattributed residual', 'HTTPS://GO.EXAMPLE.INVALID/UNATTRIBUTED', 'not_canonical'],
  ['the word alone', 'UNATTRIBUTED', 'not_canonical'],
  ['68 characters', LONGEST.replace('//A', '//AA'), 'too_long'],
] as const;

describe.each(REFUSED)('refuses %s', (_, text, code) => {
  it('in both renderers, and as an expected text even if the image holds it', async () => {
    await expect(renderSvg(text, 'Q')).rejects.toMatchObject({ name: 'QrInputError', code });
    await expect(renderPng(text, 'Q', 1024)).rejects.toMatchObject({ name: 'QrInputError', code });
    if (text === '') return;
    const image = await QRCode.toBuffer(text, { errorCorrectionLevel: 'Q', margin: 4, scale: 8 });
    expect(scan(read(image))?.data).toBe(text);
    expect(await verifyDecode(image, 'png', text)).toBe(false);
  });
});

describe('verifyDecode', () => {
  const render = () => renderPng(SHORT, 'Q', 1024);
  /** The same picture as another valid PNG, after `change` has edited its pixels. */
  const repaint = async (change: (png: PNG) => void) => {
    const png = read(await render());
    change(png);
    return PNG.sync.write(png);
  };
  const invertBlock = (from: number, to: number) => (png: PNG) => {
    for (let y = from; y < to; y++) {
      for (let x = from; x < to; x++) for (let c = 0; c < 3; c++) png.data[(y * png.width + x) * 4 + c]! ^= 0xff;
    }
  };

  it('is false for another URL', async () => {
    expect(await verifyDecode(await render(), 'png', OTHER)).toBe(false);
    expect(await verifyDecode(utf8(await renderSvg(SHORT, 'Q')), 'svg', OTHER)).toBe(false);
  });

  it('is false when damage goes beyond the error correction', async () => {
    expect(await verifyDecode(await repaint(() => {}), 'png', SHORT)).toBe(true);
    expect(await verifyDecode(await repaint(invertBlock(300, 720)), 'png', SHORT)).toBe(false);
  });

  it('is false for light modules on a dark ground, which many scanners cannot read', async () => {
    expect(await verifyDecode(await repaint(invertBlock(0, 1024)), 'png', SHORT)).toBe(false);
  });

  it('is false for an SVG that renderSvg did not print, even if the code in it is right', async () => {
    const svg = await renderSvg(SHORT, 'Q');
    const tampered = {
      script: svg.replace('</svg>', '<script>1</script></svg>'),
      handler: svg.replace('<svg ', '<svg onload="1" '),
      viewBox: svg.replace('0 0 37 37', '0 0 36 36'),
      largeViewBox: svg.replace('0 0 37 37', '0 0 99 99'),
      noViewBox: svg.replace(/viewBox="[^"]*"/, ''),
      colour: svg.replace('#000000', '#777777'),
      missingRun: svg.replace(/M4 4h7v1h-7z/, ''),
      outsideRun: svg.replace('d="', 'd="M99 99h99v1h-99z'),
      byteOrderMark: `\ufeff${svg}`,
      trailingNewline: `${svg}\n`,
      empty: '',
    };
    for (const [name, text] of Object.entries(tampered)) {
      expect(text, name).not.toBe(svg);
      expect(await verifyDecode(utf8(text), 'svg', SHORT), name).toBe(false);
    }
  });

  it('is false for bytes that are not an image or are of the other format', async () => {
    const [png, svg] = [await render(), utf8(await renderSvg(SHORT, 'Q'))];
    const garbage = Uint8Array.from({ length: 512 }, (_, i) => (i * 37) % 256);
    for (const format of ['png', 'svg'] as const) {
      expect(await verifyDecode(new Uint8Array(), format, SHORT)).toBe(false);
      expect(await verifyDecode(garbage, format, SHORT)).toBe(false);
      expect(await verifyDecode(format === 'png' ? svg : png, format, SHORT)).toBe(false);
    }
    expect(await verifyDecode(png.subarray(0, png.length / 2), 'png', SHORT)).toBe(false);
  });

  it('reads a view into a larger buffer', async () => {
    const png = await render();
    const buffer = new Uint8Array(png.length + 20).fill(0xaa);
    buffer.set(png, 7);
    expect(await verifyDecode(buffer.subarray(7, 7 + png.length), 'png', SHORT)).toBe(true);
  });

  it('refuses images that could expand without limit before it decodes them', async () => {
    const png = Buffer.from(await render());
    const patched = (change: (file: Buffer) => void) => {
      const file = Buffer.from(png);
      change(file);
      return file;
    };
    const header = png.subarray(8, 33);
    const files = {
      wide: patched((file) => file.writeUInt32BE(4097, 16)),
      tall: patched((file) => file.writeUInt32BE(4097, 20)),
      interlaced: patched((file) => file.writeUInt8(1, 28)),
      secondHeader: Buffer.concat([png.subarray(0, 33), header, png.subarray(33)]),
    };
    // pngjs itself takes the second header, so only our own check can refuse it.
    expect(scan(read(files.secondHeader))?.data).toBe(SHORT);
    const decode = vi.spyOn(PNG.sync, 'read');
    for (const [name, file] of Object.entries(files)) expect(await verifyDecode(file, 'png', SHORT), name).toBe(false);
    expect(decode).not.toHaveBeenCalled();
    expect(await verifyDecode(png, 'png', SHORT)).toBe(true);
    expect(decode).toHaveBeenCalledOnce();
  });
});
