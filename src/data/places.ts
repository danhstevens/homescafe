import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { cacheGet, cachePut, DAY } from "../cache.ts";
import { bboxOf, center, distanceToBBox, distanceToRings, expand, GridIndex, tilesFor, type BBox, type LatLng } from "../geo.ts";
import { semaphore, singleFlight, UpstreamError } from "./http.ts";
import { config } from "../config.ts";

/**
 * Places from OpenStreetMap. Preferred source: a national extract loaded into
 * SQLite (scripts/build-places.sh), which answers instantly. Fallback: live
 * Overpass per 0.2° tile, cached 30 days; public Overpass servers are slow and
 * sometimes full, so callers give it a time budget.
 */
type Tags = Record<string, string | undefined>;
const is = (k: string, ...v: string[]) => (t: Tags) => v.includes(t[k] ?? "");

export const PLACE_CATEGORIES = {
  trailhead: { label: "trailhead", q: ['nwr["highway"="trailhead"]'], match: is("highway", "trailhead") },
  park: { label: "park", q: ['nwr["leisure"="park"]', 'nwr["leisure"="nature_reserve"]'], match: is("leisure", "park", "nature_reserve") },
  playground: { label: "playground", q: ['nwr["leisure"="playground"]'], match: is("leisure", "playground") },
  dog_park: { label: "dog park", q: ['nwr["leisure"="dog_park"]'], match: is("leisure", "dog_park") },
  grocery: { label: "grocery store", q: ['nwr["shop"="supermarket"]'], match: is("shop", "supermarket") },
  school: { label: "school", q: ['nwr["amenity"="school"]'], match: is("amenity", "school") },
  cafe: { label: "coffee shop", q: ['nwr["amenity"="cafe"]'], match: is("amenity", "cafe") },
  library: { label: "library", q: ['nwr["amenity"="library"]'], match: is("amenity", "library") },
  hospital: { label: "hospital", q: ['nwr["amenity"="hospital"]'], match: is("amenity", "hospital") },
  pharmacy: { label: "pharmacy", q: ['nwr["amenity"="pharmacy"]'], match: is("amenity", "pharmacy") },
  gym: { label: "gym", q: ['nwr["leisure"="fitness_centre"]'], match: is("leisure", "fitness_centre") },
  rail_station: { label: "train or light rail station", q: ['nwr["railway"~"^(station|halt)$"]'], match: is("railway", "station", "halt") },
  golf_course: { label: "golf course", q: ['nwr["leisure"="golf_course"]'], match: is("leisure", "golf_course") },
  place_of_worship: { label: "place of worship", q: ['nwr["amenity"="place_of_worship"]'], match: is("amenity", "place_of_worship") },
  beach: { label: "beach", q: ['nwr["natural"="beach"]'], match: is("natural", "beach") },
  university: { label: "college or university", q: ['nwr["amenity"~"^(university|college)$"]'], match: is("amenity", "university", "college") },
} as const;
export type PlaceCategory = keyof typeof PLACE_CATEGORIES;
export const PLACE_KEYS = Object.keys(PLACE_CATEGORIES) as [PlaceCategory, ...PlaceCategory[]];

/** Which category an OSM feature belongs to (first match), for the extract loader. */
export function categorize(tags: Tags): PlaceCategory | null {
  for (const k of PLACE_KEYS) if (PLACE_CATEGORIES[k].match(tags)) return k;
  return null;
}

// --- Outlines ------------------------------------------------------------

type Rings = [number, number][][];

/** Outline rings of [lng, lat] packed as Float32 (about a meter of precision): [ringCount, ...ringLengths, lng, lat, ...]. */
export function encodeRings(rings: Rings): Uint8Array {
  const n = rings.reduce((t, r) => t + r.length * 2, 1 + rings.length);
  const out = new Float32Array(n);
  out[0] = rings.length;
  let k = 1 + rings.length;
  rings.forEach((r, i) => {
    out[1 + i] = r.length;
    for (const [lng, lat] of r) { out[k++] = lng; out[k++] = lat; }
  });
  return new Uint8Array(out.buffer);
}

export function decodeRings(blob: Uint8Array): Rings {
  const f = new Float32Array(blob.buffer.slice(blob.byteOffset, blob.byteOffset + blob.byteLength));
  const rings: Rings = [];
  let k = 1 + f[0]!;
  for (let i = 0; i < f[0]!; i++) {
    const ring: [number, number][] = [];
    for (let j = 0; j < f[1 + i]!; j++, k += 2) ring.push([f[k]!, f[k + 1]!]);
    rings.push(ring);
  }
  return rings;
}

// --- Local extract -------------------------------------------------------

let local: Database | null | undefined;
function localDb(): Database | null {
  if (local !== undefined) return local;
  local = existsSync(config.placesPath) ? new Database(config.placesPath, { readonly: true }) : null;
  if (local) console.log(`places: using local extract ${config.placesPath}`);
  return local;
}

/** Bounding box of the local extract, so areas outside it (e.g. a one-state test file) fall back to live Overpass. */
let coverage: BBox | null | undefined;
function localCovers(b: BBox): boolean {
  const db = localDb();
  if (!db) return false;
  if (coverage === undefined) {
    const r = db.query<{ a: number | null; b: number; c: number; d: number }, []>(
      "SELECT min(min_lat) a, max(max_lat) b, min(min_lng) c, max(max_lng) d FROM places_box",
    ).get();
    coverage = r?.a == null ? null : { minLat: r.a, maxLat: r.b, minLng: r.c, maxLng: r.d };
    console.log(`places: local extract covers ${JSON.stringify(coverage)}`);
  }
  return !!coverage && b.minLat >= coverage.minLat && b.maxLat <= coverage.maxLat && b.minLng >= coverage.minLng && b.maxLng <= coverage.maxLng;
}

/** Extracts built before outlines were stored have no places_shape table; their areas fall back to bounding boxes. */
let hasShapes: boolean | undefined;
function localItems(cat: PlaceCategory, b: BBox): Item[] {
  const db = localDb()!;
  hasShapes ??= !!db.query("SELECT 1 FROM sqlite_master WHERE name = 'places_shape'").get();
  return db.query<{ name: string; min_lat: number; max_lat: number; min_lng: number; max_lng: number; rings: Uint8Array | null }, [string, number, number, number, number]>(
    `SELECT p.name, b.min_lat, b.max_lat, b.min_lng, b.max_lng, ${hasShapes ? "s.rings" : "NULL AS rings"}
     FROM places_box b JOIN places p ON p.id = b.id ${hasShapes ? "LEFT JOIN places_shape s ON s.id = b.id" : ""}
     WHERE p.cat = ? AND b.max_lat >= ? AND b.min_lat <= ? AND b.max_lng >= ? AND b.min_lng <= ?`,
  ).all(cat, b.minLat, b.maxLat, b.minLng, b.maxLng)
    .map((r) => ({
      name: r.name,
      bbox: { minLat: r.min_lat, maxLat: r.max_lat, minLng: r.min_lng, maxLng: r.max_lng },
      ...(r.rings ? { rings: decodeRings(r.rings) } : {}),
    }));
}

// --- Overpass fallback ---------------------------------------------------

const ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
];
const TILE = 0.2;
const gate = semaphore(2);
const once = singleFlight<Item[]>();

type Item = { name: string; bbox: BBox; rings?: Rings };
type OverpassElement = { type: string; lat?: number; lon?: number; bounds?: { minlat: number; minlon: number; maxlat: number; maxlon: number }; tags?: Record<string, string> };

async function overpass(query: string): Promise<OverpassElement[]> {
  let last: unknown;
  for (const url of ENDPOINTS) {
    try {
      const res = await fetch(url, {
        method: "POST",
        body: new URLSearchParams({ data: query }),
        headers: { "User-Agent": config.userAgent },
        signal: AbortSignal.timeout(100_000),
      });
      const text = await res.text();
      if (!res.ok || !text.startsWith("{")) throw new UpstreamError("Overpass", `HTTP ${res.status} ${text.slice(0, 80)}`);
      const json = JSON.parse(text) as { elements: OverpassElement[]; remark?: string };
      if (json.remark && /runtime error|timed out/i.test(json.remark)) throw new UpstreamError("Overpass", json.remark.slice(0, 120));
      return json.elements;
    } catch (err) {
      last = err;
    }
  }
  throw last;
}

function loadTile(cat: PlaceCategory, key: string, b: BBox): Promise<Item[]> {
  const ck = `${cat}|${key}`;
  const hit = cacheGet<Item[]>("places", ck);
  if (hit) return Promise.resolve(hit.value);
  return once(ck, () => gate(async () => {
    const box = `(${b.minLat},${b.minLng},${b.maxLat},${b.maxLng})`;
    const q = `[out:json][timeout:90];(${PLACE_CATEGORIES[cat].q.map((s) => `${s}${box};`).join("")});out tags bb qt;`;
    const items = (await overpass(q)).flatMap((e): Item[] => {
      const bbox = e.bounds
        ? { minLat: e.bounds.minlat, minLng: e.bounds.minlon, maxLat: e.bounds.maxlat, maxLng: e.bounds.maxlon }
        : e.lat != null && e.lon != null ? { minLat: e.lat, minLng: e.lon, maxLat: e.lat, maxLng: e.lon } : null;
      return bbox ? [{ name: e.tags?.name ?? "", bbox }] : [];
    });
    cachePut("places", ck, items, 30 * DAY);
    return items;
  }));
}

/** The nearest place, its distance, and where it is (the middle of its mapped box). */
export type NearestPlace = { name: string; meters: number; at: LatLng } | null;

// --- Names ----------------------------------------------------------------

/** A name reduced to its words: case, accents, apostrophes and punctuation don't count ("Trader Joe's" is "trader joes"). */
const nameWords = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/&/g, " and ").replace(/['’.]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Whether a mapped place carries the name the user said. The said name has to appear as whole
 * words ("Whole Foods" is "Whole Foods Market"; "Target" isn't "Targeted Fitness"), or be the
 * mapped name's first words run together ("HEB" is "H-E-B Grocery"). A place mapped without a
 * name never matches.
 */
export function nameMatches(said: string, mapped: string): boolean {
  const want = nameWords(said), have = nameWords(mapped);
  if (!want || !have) return false;
  if (` ${have} `.includes(` ${want} `)) return true;
  const joined = want.replaceAll(" ", "");
  let lead = "";
  for (const word of have.split(" ")) {
    lead += word;
    if (lead === joined) return true;
    if (lead.length >= joined.length) break;
  }
  return false;
}

/** True when the national extract answers for these points out to `maxMeters`, so a wide search costs no requests. */
export function placesAreLocal(points: LatLng[], maxMeters: number): boolean {
  const bb = bboxOf(points);
  return !!bb && localCovers(expand(bb, maxMeters));
}

/** Meters from p to a place: its outline when stored, else its bounding box (exact for points). */
export function distanceToItem(p: LatLng, it: Item): number {
  const box = distanceToBBox(p, it.bbox);
  return it.rings ? Math.max(box, distanceToRings(p, it.rings)) : box;
}

/**
 * Nearest mapped place of a category to each point, straight-line, searching up to
 * `maxMeters`. Areas like parks are measured to their outline from the local extract;
 * the Overpass fallback only has bounding boxes. With `name`, only places carrying that
 * name count (a chain's branches: any Trader Joe's), which is the same area data, filtered.
 */
export async function nearestPlaces(points: LatLng[], cat: PlaceCategory, maxMeters: number, name?: string): Promise<NearestPlace[]> {
  const bb = bboxOf(points);
  if (!bb) return [];
  const area = expand(bb, maxMeters);
  const tiles = localCovers(area) ? [localItems(cat, area)] : await Promise.all(tilesFor(area, TILE).map((t) => loadTile(cat, t.key, t.bbox)));
  const items = name ? tiles.flat().filter((it) => nameMatches(name, it.name)) : tiles.flat();
  const cell = 0.02;
  const index = new GridIndex<Item>(cell);
  // A chain has a handful of branches in a metro: testing each beats walking the grid's cells.
  const few = items.length <= 64;
  if (!few) for (const it of items) index.add(it.bbox, it);
  const rings = Math.ceil(maxMeters / 2000) + 1;
  const label = PLACE_CATEGORIES[cat].label;
  return points.map((p) => {
    let best: NearestPlace = null;
    for (const it of few ? items : index.near(p, rings)) {
      // The box is never farther than the outline, so it rules out most candidates cheaply.
      if (distanceToBBox(p, it.bbox) > Math.min(maxMeters, best?.meters ?? Infinity)) continue;
      const d = distanceToItem(p, it);
      if (d <= maxMeters && (!best || d < best.meters)) best = { name: it.name || `Unnamed ${label}`, meters: d, at: center(it.bbox) };
    }
    return best;
  });
}
