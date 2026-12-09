import { config } from "../config.ts";

/**
 * Basemap tiles for the widget's map (Esri Light/Dark Gray Canvas: a base layer
 * plus a labels layer), proxied so the widget CSP only needs our own origin. Tiles
 * pass through with long browser caching; a small in-memory cache absorbs repeat views.
 */
const LAYERS = {
  "light/base": "World_Light_Gray_Base",
  "light/ref": "World_Light_Gray_Reference",
  "dark/base": "World_Dark_Gray_Base",
  "dark/ref": "World_Dark_Gray_Reference",
} as const;
const memory = new Map<string, { type: string; data: Uint8Array }>();
const MEMORY_MAX = 3000;

const image = (t: { type: string; data: Uint8Array }) =>
  new Response(t.data as Uint8Array<ArrayBuffer>, { headers: { "Content-Type": t.type, "Cache-Control": "public, max-age=604800" } });

/** Handles GET /tiles/{light|dark}/{base|ref}/{z}/{x}/{y} */
export async function handleTile(url: URL): Promise<Response> {
  const m = url.pathname.match(/^\/tiles\/((?:light|dark)\/(?:base|ref))\/(\d{1,2})\/(\d{1,7})\/(\d{1,7})$/);
  if (!m) return new Response("Not found", { status: 404 });
  const [, layer, zs, xs, ys] = m as unknown as [string, keyof typeof LAYERS, string, string, string];
  const z = Number(zs), x = Number(xs), y = Number(ys);
  if (z > 16 || x >= 2 ** z || y >= 2 ** z) return new Response("Not found", { status: 404 });

  const key = `${layer}/${z}/${x}/${y}`;
  const hit = memory.get(key);
  if (hit) return image(hit);
  try {
    const res = await fetch(`https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/${LAYERS[layer]}/MapServer/tile/${z}/${y}/${x}`, {
      headers: { "User-Agent": config.userAgent }, signal: AbortSignal.timeout(10_000),
    });
    const type = res.headers.get("content-type") ?? "";
    if (!res.ok || !type.startsWith("image/")) return new Response("Tile unavailable", { status: 502 });
    const t = { type, data: new Uint8Array(await res.arrayBuffer()) };
    if (memory.size >= MEMORY_MAX) memory.delete(memory.keys().next().value!);
    memory.set(key, t);
    return image(t);
  } catch {
    return new Response("Tile unavailable", { status: 502 });
  }
}
