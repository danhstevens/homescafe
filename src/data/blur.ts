import { inflateSync } from "node:zlib";

/**
 * Owners can ask Google to blur their house in Street View, and the metadata doesn't say
 * so. The photo does: the camera faces the home, so a blurred house is a smooth patch in
 * the middle of the frame. Measured on real photos (mean absolute Laplacian, 320x200 grey):
 * blurred houses 1.1-1.2, ordinary ones 24-57.
 */
const BLURRED_BELOW = 5;

/** True when the middle of a Street View photo has almost no detail: a house blurred on request. */
export async function looksBlurred(jpeg: Uint8Array): Promise<boolean> {
  return (await centerSharpness(jpeg)) < BLURRED_BELOW;
}

/** Mean absolute Laplacian of the middle of the photo, where the camera points at the home. */
export async function centerSharpness(jpeg: Uint8Array): Promise<number> {
  // Bun.Image has no raw-pixel output; an uncompressed PNG is the next best thing.
  const png = await new Bun.Image(jpeg).resize(320, 200).modulate({ saturation: 0 }).png({ compressionLevel: 0 }).bytes();
  const { w, h, grey } = decodePng(png);
  let sum = 0, n = 0;
  for (let y = Math.max(1, Math.floor(h * 0.15)); y < Math.min(h - 1, Math.floor(h * 0.7)); y++) {
    for (let x = Math.max(1, Math.floor(w * 0.25)); x < Math.min(w - 1, Math.floor(w * 0.75)); x++) {
      const i = y * w + x;
      sum += Math.abs(4 * grey[i]! - grey[i - 1]! - grey[i + 1]! - grey[i - w]! - grey[i + w]!);
      n++;
    }
  }
  return n ? sum / n : 0;
}

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 };

/** The first channel of an 8-bit, non-interlaced PNG (grey or RGB(A) made grey), unfiltered. */
function decodePng(png: Uint8Array): { w: number; h: number; grey: Uint8Array } {
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let w = 0, h = 0, bpp = 0;
  const idat: Uint8Array[] = [];
  for (let o = 8; o + 8 <= png.length;) {
    const len = dv.getUint32(o);
    const type = String.fromCharCode(...png.subarray(o + 4, o + 8));
    if (type === "IHDR") {
      w = dv.getUint32(o + 8); h = dv.getUint32(o + 12);
      if (png[o + 16] !== 8 || png[o + 20] !== 0) throw new Error("unexpected PNG layout");
      bpp = CHANNELS[png[o + 17]!] ?? 0;
    }
    if (type === "IDAT") idat.push(png.subarray(o + 8, o + 8 + len));
    o += 12 + len;
  }
  if (!w || !h || !bpp) throw new Error("unexpected PNG layout");
  const raw = inflateSync(Buffer.concat(idat));
  const stride = w * bpp;
  const px = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)];
    const row = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x++) {
      const i = y * stride + x;
      const a = x >= bpp ? px[i - bpp]! : 0, b = y ? px[i - stride]! : 0, c = x >= bpp && y ? px[i - stride - bpp]! : 0;
      let pred = 0;
      if (filter === 1) pred = a;
      else if (filter === 2) pred = b;
      else if (filter === 3) pred = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      px[i] = (raw[row + x]! + pred) & 255;
    }
  }
  const grey = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) grey[i] = px[i * bpp]!;
  return { w, h, grey };
}
