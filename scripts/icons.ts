// Renders the PNG and ICO icons from the two SVGs in plugin/assets, with headless Chrome.
//   bun scripts/icons.ts
// icon.svg is the icon; icon-small.svg is the same drawing made heavier for 16-48px.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const assets = join(import.meta.dir, "../plugin/assets");
const icon = await Bun.file(join(assets, "icon.svg")).text();
const small = await Bun.file(join(assets, "icon-small.svg")).text();
const tmp = mkdtempSync(join(tmpdir(), "homescafe-icons-"));

function render(svg: string, size: number): Uint8Array {
  const page = join(tmp, "page.html"), out = join(tmp, `${size}.png`);
  const src = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
  writeFileSync(page, `<style>html,body{margin:0;background:transparent}img{display:block}</style><img src="${src}" width="${size}" height="${size}">`);
  const run = Bun.spawnSync([CHROME, "--headless", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1",
    "--default-background-color=00000000", `--window-size=${size},${size}`, `--screenshot=${out}`, `file://${page}`]);
  if (run.exitCode !== 0) throw new Error(`Chrome failed rendering ${size}px: ${run.stderr.toString()}`);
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

try {
  await Bun.write(join(assets, "icon.png"), render(icon, 512));
  // iOS rounds the corners itself and fills transparency with black, so this one is full-bleed.
  await Bun.write(join(assets, "apple-touch-icon.png"), render(icon.replace(/ rx="\d+"/, ""), 180));
  await Bun.write(join(assets, "favicon.ico"), ico([16, 32, 48].map((size) => ({ size, png: render(small, size) }))));
  console.log("wrote icon.png, apple-touch-icon.png, favicon.ico");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
