// Renders the PNG and ICO icons from the two SVGs in plugin/assets, with headless Chrome.
//   bun scripts/icons.ts
// icon.svg is the icon; icon-small.svg is the same drawing made heavier for 16-48px.
// Also renders .github/social-preview.png, which GitHub can't take from the repo: upload it
// by hand under Settings > General > Social preview.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { deflateSync, inflateSync } from "node:zlib";
import { join } from "node:path";

const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const assets = join(import.meta.dir, "../plugin/assets");
const icon = await Bun.file(join(assets, "icon.svg")).text();
const small = await Bun.file(join(assets, "icon-small.svg")).text();
const tmp = mkdtempSync(join(tmpdir(), "homescafe-icons-"));

function render(svg: string, width: number, height = width): Uint8Array {
  const page = join(tmp, "page.html"), out = join(tmp, `${width}x${height}.png`);
  const src = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
  writeFileSync(page, `<style>html,body{margin:0;background:transparent}img{display:block}</style><img src="${src}" width="${width}" height="${height}">`);
  const run = Bun.spawnSync([CHROME, "--headless", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1",
    "--default-background-color=00000000", `--window-size=${width},${height}`, `--screenshot=${out}`, `file://${page}`]);
  if (run.exitCode !== 0) throw new Error(`Chrome failed rendering ${width}x${height}: ${run.stderr.toString()}`);
  return readFileSync(out);
}

/** An .ico holding PNG images, which every current browser reads. */
function ico(images: { size: number; png: Uint8Array }[]): Uint8Array {
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(({ size, png }, i) => {
    const e = 6 + 16 * i;
    head.writeUInt8(size % 256, e);
    head.writeUInt8(size % 256, e + 1);
    head.writeUInt16LE(1, e + 4);
    head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(png.length, e + 8);
    head.writeUInt32LE(offset, e + 12);
    offset += png.length;
  });
  return Buffer.concat([head, ...images.map((i) => i.png)]);
}

/** Reads an 8-bit RGB or RGBA PNG (what Chrome writes) into RGBA pixels. */
function decodePng(png: Uint8Array): { width: number; height: number; rgba: Uint8Array } {
  const b = Buffer.from(png);
  let width = 0, height = 0, channels = 0;
  const idat: Buffer[] = [];
  for (let at = 8; at < b.length;) {
    const len = b.readUInt32BE(at), type = b.toString("latin1", at + 4, at + 8), data = b.subarray(at + 8, at + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      if (data[8] !== 8 || data[12] !== 0) throw new Error("only 8-bit, non-interlaced PNGs");
      channels = data[9] === 6 ? 4 : data[9] === 2 ? 3 : 0;
      if (!channels) throw new Error(`unsupported PNG color type ${data[9]}`);
    } else if (type === "IDAT") idat.push(data);
    at += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat)), stride = width * channels;
  const px = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!, row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? px[y * stride + x - channels]! : 0, up = y ? px[(y - 1) * stride + x]! : 0;
      const ul = y && x >= channels ? px[(y - 1) * stride + x - channels]! : 0;
      const pa = Math.abs(up - ul), pb = Math.abs(a - ul), pc = Math.abs(a + up - 2 * ul);
      const pred = filter === 1 ? a : filter === 2 ? up : filter === 3 ? (a + up) >> 1
        : filter === 4 ? (pa <= pb && pa <= pc ? a : pb <= pc ? up : ul) : 0;
      px[y * stride + x] = (row[x]! + pred) & 255;
    }
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba.set(px.subarray(i * channels, i * channels + 3), i * 4);
    rgba[i * 4 + 3] = channels === 4 ? px[i * channels + 3]! : 255;
  }
  return { width, height, rgba };
}

/**
 * A two-colour, opaque drawing as a 4-bit palette PNG: each pixel snapped to one of 16 steps
 * between the background and the drawing's colour, which keeps the edges smooth. A fraction of
 * Chrome's size, for directories that cap an icon's file size.
 */
function twoTonePng(png: Uint8Array, bg: [number, number, number], fg: [number, number, number]): Uint8Array {
  const { width, height, rgba } = decodePng(png);
  const LEVELS = 16;
  const d = [0, 1, 2].map((c) => fg[c]! - bg[c]!), dd = d.reduce((s, v) => s + v * v, 0);
  const stride = Math.ceil(width / 2) + 1, raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    const t = [0, 1, 2].reduce((s, c) => s + (rgba[i + c]! - bg[c]!) * d[c]!, 0) / dd;
    const level = Math.max(0, Math.min(LEVELS - 1, Math.round(t * (LEVELS - 1))));
    raw[y * stride + 1 + (x >> 1)]! |= x % 2 ? level : level << 4;
  }
  const palette = Buffer.alloc(LEVELS * 3);
  for (let l = 0; l < LEVELS; l++) for (let c = 0; c < 3; c++) palette[l * 3 + c] = Math.round(bg[c]! + (d[c]! * l) / (LEVELS - 1));
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(data.length); head.write(type, 4, "latin1");
    const crc = Buffer.alloc(4); crc.writeUInt32BE(Bun.hash.crc32(Buffer.concat([head.subarray(4), data])) >>> 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width); ihdr.writeUInt32BE(height, 4); ihdr[8] = 4; ihdr[9] = 3;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("PLTE", palette),
    chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

/** The link-preview card for the repo: the icon, the name and the README's tagline. */
function socialPreview(): string {
  const tile = icon.replace(/<svg [^>]*>/, '<svg x="130" y="180" width="280" height="280" viewBox="0 0 512 512">');
  const font = `font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif"`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="640" viewBox="0 0 1280 640">
  <rect width="1280" height="640" fill="#F5F2EC"/>
  ${tile}
  <text x="476" y="218" ${font} font-size="24" font-weight="600" fill="#5E7A6F" letter-spacing="4">CHATGPT PLUGIN</text>
  <text x="470" y="340" ${font} font-size="124" font-weight="700" fill="#1F5F4A" letter-spacing="-2">HomesCafe</text>
  <text x="474" y="420" ${font} font-size="50" fill="#4A5A54">Search beyond beds and baths.</text>
</svg>`;
}

try {
  await Bun.write(join(assets, "icon.png"), render(icon, 512));
  // iOS rounds the corners itself and fills transparency with black, so this one is full-bleed.
  await Bun.write(join(assets, "apple-touch-icon.png"), render(icon.replace(/ rx="\d+"/, ""), 180));
  // App directories round the corners themselves and cap the file size: full-bleed, square, small.
  await Bun.write(join(assets, "app-icon.png"), twoTonePng(render(icon.replace(/ rx="\d+"/, ""), 512), [0x1f, 0x5f, 0x4a], [255, 255, 255]));
  await Bun.write(join(assets, "favicon.ico"), ico([16, 32, 48].map((size) => ({ size, png: render(small, size) }))));
  await Bun.write(join(import.meta.dir, "../.github/social-preview.png"), render(socialPreview(), 1280, 640));
  console.log("wrote icon.png, apple-touch-icon.png, app-icon.png, favicon.ico, .github/social-preview.png");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
