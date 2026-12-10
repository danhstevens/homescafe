import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { config } from "../config.ts";
import { cached, cacheGet, cachePut, DAY, getBlob, putBlob } from "../cache.ts";
import { looksBlurred } from "./blur.ts";
import { fetchJson } from "./http.ts";

/**
 * Street View and satellite photos, proxied through this server so the API key
 * stays here and the widget CSP only needs our own origin. URLs are signed so the
 * proxy can't be used for arbitrary coordinates.
 */
const secret = createHash("sha256").update(`homescafe-img|${config.googleKey || config.rentcastKey || "dev"}`).digest();

const fmt = (n: number) => n.toFixed(5);
const sig = (kind: string, lat: string, lng: string, built = "") =>
  createHmac("sha256", secret).update(`${kind}|${lat}|${lng}${built ? `|${built}` : ""}`).digest("base64url").slice(0, 16);

export type Photos = { streetView?: string; satellite: string };

/**
 * `yearBuilt` rides along (signed) on the Street View URL: a panorama taken no later
 * than the year the home was built shows the lot before it, often a different building.
 */
export function photoUrls(lat: number, lng: number, yearBuilt?: number): Photos {
  const la = fmt(lat), ln = fmt(lng);
  const built = yearBuilt != null && Number.isInteger(yearBuilt) ? String(yearBuilt) : "";
  const url = (kind: "sv" | "sat", b = "") => `${config.publicUrl}/img/${kind}/${la},${ln}.jpg?${b ? `built=${b}&` : ""}s=${sig(kind, la, ln, b)}`;
  return { ...(config.googleKey ? { streetView: url("sv", built) } : {}), satellite: url("sat") };
}

function verify(kind: string, lat: string, lng: string, s: string | null, built = ""): boolean {
  if (!s) return false;
  const want = Buffer.from(sig(kind, lat, lng, built));
  const got = Buffer.from(s);
  return want.length === got.length && timingSafeEqual(want, got);
}

// Google's terms limit caching of Street View imagery, so image bytes are kept
// only briefly in memory; the (free) metadata answer is cached.
const memory = new Map<string, { at: number; data: Uint8Array }>();
const MEMORY_MS = 3600_000;
const MEMORY_MAX = 300;

function remember(key: string, data: Uint8Array) {
  if (memory.size >= MEMORY_MAX) memory.delete(memory.keys().next().value!);
  memory.set(key, { at: Date.now(), data });
}

const jpeg = (data: Uint8Array, maxAge: number) =>
  new Response(data as Uint8Array<ArrayBuffer>, { headers: { "Content-Type": "image/jpeg", "Cache-Control": `public, max-age=${maxAge}` } });

async function streetView(lat: string, lng: string, built: string): Promise<Response> {
  if (!config.googleKey) return new Response("Street View not configured", { status: 404 });
  const key = `${lat},${lng}`;
  const base = new URLSearchParams({ location: key, source: "outdoor", radius: "60", key: config.googleKey });
  const meta = await cached("sv-meta", key, 30 * DAY, () =>
    fetchJson<{ status: string; date?: string; pano_id?: string; copyright?: string }>("Street View", `https://maps.googleapis.com/maps/api/streetview/metadata?${base}`));
  if (meta.status !== "OK") return new Response("No Street View here", { status: 404, headers: { "Cache-Control": "public, max-age=86400" } });
  // Without Google's own credit it's a photosphere someone uploaded, often inside a bar or shop.
  if (!/Google/.test(meta.copyright ?? "")) return new Response("No Google Street View here", { status: 404, headers: { "Cache-Control": "public, max-age=86400" } });
  // Metadata dates are "YYYY-MM". Taken in or before the year built, the photo shows the lot before this home.
  const taken = Number(meta.date?.slice(0, 4));
  if (built && taken && taken <= Number(built)) return new Response("Street View predates the home", { status: 404, headers: { "Cache-Control": "public, max-age=86400" } });
  // Only the verdict is kept (by panorama, so a new photo is looked at afresh), never the image.
  const pano = meta.pano_id ?? key;
  const blurred = () => new Response("House blurred in Street View", { status: 404, headers: { "Cache-Control": "public, max-age=86400" } });
  if (cacheGet<boolean>("sv-blurred", pano)?.value) return blurred();

  const hit = memory.get(key);
  if (hit && Date.now() - hit.at < MEMORY_MS) return jpeg(hit.data, 86400);

  base.set("size", "640x400");
  base.set("fov", "80");
  const res = await fetch(`https://maps.googleapis.com/maps/api/streetview?${base}`, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) return new Response("Street View error", { status: 502 });
  const data = new Uint8Array(await res.arrayBuffer());
  const isBlurred = await looksBlurred(data).catch((err: unknown) => {
    console.warn("street view blur check failed:", err instanceof Error ? err.message : err);
    return false;
  });
  cachePut("sv-blurred", pano, isBlurred, 30 * DAY);
  if (isBlurred) return blurred();
  remember(key, data);
  return jpeg(data, 86400);
}

async function satellite(lat: string, lng: string): Promise<Response> {
  const key = `sat:${lat},${lng}`;
  const blob = getBlob(key);
  if (blob) return jpeg(blob.data, 7 * 86400);
  const la = Number(lat), ln = Number(lng);
  // ~160 m x 100 m around the home, matching the 640x400 image.
  const dLat = 50 / 111_320, dLng = 80 / (111_320 * Math.cos((la * Math.PI) / 180));
  const p = new URLSearchParams({
    bbox: `${ln - dLng},${la - dLat},${ln + dLng},${la + dLat}`, bboxSR: "4326", imageSR: "3857",
    size: "640,400", format: "jpg", f: "image",
  });
  const res = await fetch(`https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export?${p}`, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok || !res.headers.get("content-type")?.startsWith("image/")) return new Response("Imagery error", { status: 502 });
  const data = new Uint8Array(await res.arrayBuffer());
  putBlob(key, "image/jpeg", data, 7 * DAY);
  return jpeg(data, 7 * 86400);
}

/** Handles GET /img/{sv|sat}/{lat},{lng}.jpg?s=signature */
export async function handleImage(url: URL): Promise<Response> {
  const m = url.pathname.match(/^\/img\/(sv|sat)\/(-?\d+\.\d{5}),(-?\d+\.\d{5})\.jpg$/);
  if (!m) return new Response("Not found", { status: 404 });
  const [, kind, lat, lng] = m as unknown as [string, "sv" | "sat", string, string];
  const built = kind === "sv" ? url.searchParams.get("built") ?? "" : "";
  if (!verify(kind, lat, lng, url.searchParams.get("s"), built)) return new Response("Bad signature", { status: 403 });
  try {
    return kind === "sv" ? await streetView(lat, lng, built) : await satellite(lat, lng);
  } catch (err) {
    console.error("image proxy failed:", err);
    return new Response("Image unavailable", { status: 502 });
  }
}
