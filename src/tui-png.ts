// A small PNG decoder for the TUI's "view screen" modal: QEMU's screendump PNG in, RGBA out.
// Handles every non-interlaced colour type at 1-16 bits, which covers what QEMU writes.
import zlib from 'node:zlib';

export interface Rgba { width: number; height: number; data: Uint8Array }

const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

export function decodePng(buf: Uint8Array): Rgba {
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  if (b.length < 8 || SIG.some((v, i) => b[i] !== v)) throw new Error('not a PNG');
  let width = 0, height = 0, depth = 0, type = 0, interlace = 0;
  let palette: Buffer | null = null;
  let trns: Buffer | null = null;
  const idat: Buffer[] = [];
  for (let p = 8; p + 8 <= b.length;) {
    const len = b.readUInt32BE(p);
    const kind = b.toString('latin1', p + 4, p + 8);
    const body = b.subarray(p + 8, p + 8 + len);
    if (kind === 'IHDR') { width = body.readUInt32BE(0); height = body.readUInt32BE(4); depth = body[8]; type = body[9]; interlace = body[12]; }
    else if (kind === 'PLTE') palette = body;
    else if (kind === 'tRNS') trns = body;
    else if (kind === 'IDAT') idat.push(body);
    else if (kind === 'IEND') break;
    p += 12 + len;
  }
  const channels = CHANNELS[type];
  if (!width || !height || !channels) throw new Error('unsupported PNG');
  if (interlace) throw new Error('interlaced PNG is not supported');
  if (type === 3 && !palette) throw new Error('PNG palette missing');

  const raw = zlib.inflateSync(Buffer.concat(idat));
  const bpp = Math.max(1, (channels * depth) >> 3); // bytes per pixel, for the filters
  const stride = Math.ceil((width * channels * depth) / 8);
  if (raw.length < (stride + 1) * height) throw new Error('truncated PNG');
  const out = new Uint8Array(width * height * 4);
  let prev = new Uint8Array(stride);
  let line = new Uint8Array(stride);

  for (let y = 0; y < height; y++) {
    const at = y * (stride + 1);
    const filter = raw[at];
    for (let i = 0; i < stride; i++) {
      const x = raw[at + 1 + i];
      const a = i >= bpp ? line[i - bpp] : 0;
      const up = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let v = x;
      if (filter === 1) v = x + a;
      else if (filter === 2) v = x + up;
      else if (filter === 3) v = x + ((a + up) >> 1);
      else if (filter === 4) { const pa = Math.abs(up - c), pb = Math.abs(a - c), pc = Math.abs(a + up - 2 * c); v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? up : c); }
      line[i] = v & 255;
    }
    // One sample as 0-255 (palette indexes stay raw).
    const sample = (px: number, ch: number): number => {
      if (depth === 8) return line[px * channels + ch];
      if (depth === 16) return line[(px * channels + ch) * 2];
      const bit = (px * channels + ch) * depth;
      const v = (line[bit >> 3] >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
      return type === 3 ? v : Math.round((v * 255) / ((1 << depth) - 1));
    };
    const pal = palette as Buffer | null;
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (type === 2 || type === 6) { out[o] = sample(x, 0); out[o + 1] = sample(x, 1); out[o + 2] = sample(x, 2); out[o + 3] = type === 6 ? sample(x, 3) : 255; }
      else if (type === 3 && pal) { const i = sample(x, 0); out[o] = pal[i * 3] ?? 0; out[o + 1] = pal[i * 3 + 1] ?? 0; out[o + 2] = pal[i * 3 + 2] ?? 0; out[o + 3] = trns && i < trns.length ? trns[i] : 255; }
      else { const g = sample(x, 0); out[o] = g; out[o + 1] = g; out[o + 2] = g; out[o + 3] = type === 4 ? sample(x, 1) : 255; }
    }
    const t = prev; prev = line; line = t;
  }
  return { width, height, data: out };
}
