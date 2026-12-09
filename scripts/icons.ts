// Renders the PNG and ICO icons from the two SVGs in plugin/assets, with headless Chrome.
//   bun scripts/icons.ts
// icon.svg is the icon; icon-small.svg is the same drawing made heavier for 16-48px.
// Also renders .github/social-preview.png, which GitHub can't take from the repo: upload it
// by hand under Settings > General > Social preview.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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
  await Bun.write(join(assets, "favicon.ico"), ico([16, 32, 48].map((size) => ({ size, png: render(small, size) }))));
  await Bun.write(join(import.meta.dir, "../.github/social-preview.png"), render(socialPreview(), 1280, 640));
  console.log("wrote icon.png, apple-touch-icon.png, favicon.ico, .github/social-preview.png");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
