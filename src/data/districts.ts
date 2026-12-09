import { cached, DAY } from "../cache.ts";
import { bboxOf, inBBox, inRings, tilesFor, type BBox, type LatLng } from "../geo.ts";
import { fetchJson, semaphore, singleFlight } from "./http.ts";

/**
 * School districts from the Census Bureau's TIGERweb service: unified (K-12) districts and,
 * where a state splits them, elementary and secondary ones. A boundary says which district
 * serves an address. It is not a school's attendance zone and says nothing about quality.
 *
 * Which districts touch an area is cached per tile and each boundary once per district, so a
 * search tests its homes locally instead of asking about them one at a time.
 */
const SCHOOL = "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/School/MapServer";
const LAYERS = [{ id: 0, level: "unified" }, { id: 2, level: "elementary" }, { id: 1, level: "secondary" }] as const;
const TILE = 0.2;
const gate = semaphore(3);
const onceTile = singleFlight<District[]>();
const onceShape = singleFlight<DistrictShape | null>();

export type DistrictLevel = (typeof LAYERS)[number]["level"];
export type District = { geoid: string; name: string; level: DistrictLevel; grades?: string };
export type DistrictShape = { bbox: BBox; rings: [number, number][][] };

type Attrs = { GEOID?: string | null; NAME?: string | null; LOGRADE?: string | null; HIGRADE?: string | null };
type EsriResponse = { features?: { attributes: Attrs; geometry?: { rings?: [number, number][][] } }[]; exceededTransferLimit?: boolean; error?: { message: string } };

const grade = (g?: string | null) => (!g ? undefined : g === "KG" ? "K" : g === "PK" ? "PK" : String(Number(g) || g));

/** Pure: one TIGERweb feature -> a district, or null for the Census placeholder where no district is defined. */
export function toDistrict(a: Attrs, level: DistrictLevel): District | null {
  const geoid = a.GEOID ?? "", name = (a.NAME ?? "").trim();
  if (!/^\d{7}$/.test(geoid) || !name || geoid.endsWith("99997") || /not defined/i.test(name)) return null;
  const lo = grade(a.LOGRADE), hi = grade(a.HIGRADE);
  return { geoid, name, level, ...(lo && hi ? { grades: `${lo}-${hi}` } : {}) };
}

async function query(layer: number, params: Record<string, string>) {
  const p = new URLSearchParams({ outFields: "GEOID,NAME,LOGRADE,HIGRADE", returnGeometry: "false", f: "json", ...params });
  const res = await gate(() => fetchJson<EsriResponse>("Census TIGERweb", `${SCHOOL}/${layer}/query?${p}`, { timeoutMs: 30_000 }));
  if (res.error) throw new Error(`TIGERweb: ${res.error.message}`);
  // A partial list would read as "this home is in no district", so it's an error instead.
  if (res.exceededTransferLimit) throw new Error("TIGERweb: school district list was cut short");
  return res.features ?? [];
}

async function list(params: Record<string, string>): Promise<District[]> {
  const perLayer = await Promise.all(LAYERS.map(async (l) => (await query(l.id, params)).map((f) => toDistrict(f.attributes, l.level))));
  return perLayer.flat().filter((d): d is District => d != null);
}

function loadTile(key: string, b: BBox): Promise<District[]> {
  return onceTile(key, () => cached("districts", key, 30 * DAY, () => list({
    geometry: JSON.stringify({ xmin: b.minLng, ymin: b.minLat, xmax: b.maxLng, ymax: b.maxLat, spatialReference: { wkid: 4326 } }),
    geometryType: "esriGeometryEnvelope", inSR: "4326", spatialRel: "esriSpatialRelIntersects", where: "1=1",
  })));
}

const shapeKey = (d: Pick<District, "geoid" | "level">) => `${d.level}:${d.geoid}`;

/** A district's boundary, or null when the service has no geometry for it. */
export function districtShape(d: Pick<District, "geoid" | "level">): Promise<DistrictShape | null> {
  const key = shapeKey(d);
  return onceShape(key, () => cached("district-shape", key, 30 * DAY, async () => {
    const layer = LAYERS.find((l) => l.level === d.level)!.id;
    const fs = await query(layer, { where: `GEOID='${d.geoid.replace(/\D/g, "")}'`, returnGeometry: "true", outSR: "4326", geometryPrecision: "5" });
    const rings = fs.flatMap((f) => f.geometry?.rings ?? []).filter((r) => r.length >= 4);
    if (!rings.length) return null;
    return { rings, bbox: bboxOf(rings.flat().map(([lng, lat]) => ({ lat, lng })))! };
  }));
}

/** The districts each point is inside: one unified district, or an elementary and a secondary one. Empty = none mapped there. */
export async function districtsAt(points: LatLng[]): Promise<District[][]> {
  const bb = bboxOf(points);
  if (!bb) return [];
  const listed = new Map<string, District>();
  for (const d of (await Promise.all(tilesFor(bb, TILE).map((t) => loadTile(t.key, t.bbox)))).flat()) listed.set(shapeKey(d), d);
  const shaped = await Promise.all([...listed.values()].map(async (d) => ({ d, shape: await districtShape(d) })));
  return points.map((p) => shaped.filter(({ shape }) => shape && inBBox(p, shape.bbox) && inRings(p, shape.rings)).map(({ d }) => d));
}

/** Every district in a state (2-letter code), for finding one by name. Empty for a code that isn't a state. */
export async function districtsInState(state: string): Promise<District[]> {
  const fips = STATE_FIPS[state.toUpperCase()];
  if (!fips) return [];
  return cached("districts-state", fips, 30 * DAY, () => list({ where: `STATE='${fips}'` }));
}

// --- Matching a district by the name the user said ------------------------------

const STOP = new Set(["school", "schools", "district", "districts", "public", "of", "the", "in", "and", "no", "number", "sd"]);
const SPELLED: Record<string, string> = { isd: "independent", usd: "unified", saint: "st" };

/** The words that tell districts apart: "Cherry Creek School District 5" -> cherry, creek, 5. */
export function districtWords(name: string): string[] {
  return name.toLowerCase().replace(/['’.]/g, "").split(/[^a-z0-9]+/).filter(Boolean).map((w) => SPELLED[w] ?? w).filter((w) => !STOP.has(w));
}

/**
 * Pure: which of these districts the user means. Every distinguishing word they said has to
 * be in the district's name ("Cherry Creek" finds "Cherry Creek School District 5"; "Adams"
 * finds three). A district whose name is exactly what they said wins outright.
 */
export function matchDistricts<T extends { name: string }>(said: string, among: T[]): T[] {
  const want = districtWords(said);
  if (!want.length) return [];
  const hits = among.filter((d) => { const have = new Set(districtWords(d.name)); return want.every((w) => have.has(w)); });
  const exact = hits.filter((d) => districtWords(d.name).join(" ") === want.join(" "));
  return exact.length ? exact : hits;
}

/** How a home's districts read in a receipt: one name, or the elementary and secondary pair with their grades. */
export function describeDistricts(ds: District[]): string {
  if (ds.length === 1) return ds[0]!.name;
  return ds.map((d) => `${d.name}${d.grades ? ` (${d.grades})` : ""}`).join(" and ");
}

const STATE_FIPS: Record<string, string> = {
  AL: "01", AK: "02", AZ: "04", AR: "05", CA: "06", CO: "08", CT: "09", DE: "10", DC: "11", FL: "12", GA: "13", HI: "15", ID: "16",
  IL: "17", IN: "18", IA: "19", KS: "20", KY: "21", LA: "22", ME: "23", MD: "24", MA: "25", MI: "26", MN: "27", MS: "28", MO: "29",
  MT: "30", NE: "31", NV: "32", NH: "33", NJ: "34", NM: "35", NY: "36", NC: "37", ND: "38", OH: "39", OK: "40", OR: "41", PA: "42",
  RI: "44", SC: "45", SD: "46", TN: "47", TX: "48", UT: "49", VT: "50", VA: "51", WA: "52", WV: "54", WI: "55", WY: "56",
};
