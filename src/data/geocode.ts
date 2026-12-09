import { cached, DAY } from "../cache.ts";
import { simplifyRing, type LatLng } from "../geo.ts";
import { fetchJson, throttle } from "./http.ts";

export type Place = LatLng & { label: string };

type NominatimHit = { lat: string; lon: string; display_name: string; name?: string };

// Nominatim usage policy: at most 1 request per second, identify the app.
const polite = throttle(1100);

/**
 * Geocodes a place the user named ("downtown Denver", "Children's Hospital Colorado"),
 * biased toward the search area. Returns null when nothing plausible is found;
 * callers mark dependent checks unknown instead of guessing.
 */
export async function geocode(query: string, near?: LatLng): Promise<Place | null> {
  const q = query.trim();
  const key = `${q.toLowerCase()}|${near ? `${near.lat.toFixed(1)},${near.lng.toFixed(1)}` : ""}`;
  return cached("geocode", key, 30 * DAY, async () => {
    const p = new URLSearchParams({ q, format: "jsonv2", limit: "1", countrycodes: "us", addressdetails: "0" });
    if (near) {
      const d = 0.6;
      p.set("viewbox", `${near.lng - d},${near.lat + d},${near.lng + d},${near.lat - d}`);
    }
    let hits = await polite(() => fetchJson<NominatimHit[]>("Nominatim", `https://nominatim.openstreetmap.org/search?${p}`));
    if (!hits.length && near) {
      // Bias, not bound: retry nationally once.
      p.delete("viewbox");
      hits = await polite(() => fetchJson<NominatimHit[]>("Nominatim", `https://nominatim.openstreetmap.org/search?${p}`));
    }
    const h = hits[0];
    if (!h) return null;
    return { lat: Number(h.lat), lng: Number(h.lon), label: shortLabel(h.display_name) };
  });
}

/** "Renaissance Hotel, 918, 17th Street, Central Business District, Denver, Colorado, 80202, United States" -> "17th Street, Central Business District, Denver" */
function shortLabel(display: string): string {
  const parts = display.split(",").map((s) => s.trim()).filter((s) => s && !/^\d+$/.test(s) && s !== "United States");
  return parts.slice(0, 4).join(", ");
}

export type Rings = [number, number][][];

/** A place named as the search area: a neighborhood, a town, or a landmark to search around. */
export type NamedArea = {
  /** "Capitol Hill" */
  name: string;
  /** "Capitol Hill, Denver, CO" */
  label: string;
  /** 2-letter state code, when OpenStreetMap gives one. */
  state?: string;
  center: LatLng;
  /** Outline rings of [lng, lat] when OpenStreetMap maps the place as an area rather than a point. */
  rings?: Rings;
  /**
   * city: a municipality, better searched by city and state.
   * neighborhood: somewhere people live (neighborhood, district, county), so homes are in it.
   * feature: a park, lake, campus or landmark, so homes are near it.
   */
  kind: "city" | "neighborhood" | "feature";
};

type AreaHit = {
  lat: string; lon: string; display_name: string; name?: string;
  category?: string; addresstype?: string;
  address?: Record<string, string | undefined>;
  geojson?: { type: string; coordinates: unknown };
};

const CITY_TYPES = new Set(["city", "town", "village", "municipality"]);
/** Outlines go to the widget and into every containment test, so a very detailed one is thinned. */
const MAX_VERTICES = 600;

/** Pure: one Nominatim result -> a named area. */
export function toNamedArea(h: AreaHit): NamedArea {
  const a = h.address ?? {};
  const name = h.name || h.display_name.split(",")[0]!.trim();
  const state = a["ISO3166-2-lvl4"]?.match(/^US-([A-Z]{2})$/)?.[1];
  const kind = CITY_TYPES.has(h.addresstype ?? "") ? "city" : h.category === "place" || h.category === "boundary" ? "neighborhood" : "feature";
  const within = kind === "city" ? undefined : [a.borough, a.city, a.town, a.village, a.municipality, a.county].find((x) => x && x !== name);
  const rings = outline(h.geojson);
  return {
    name, state, kind,
    label: [name, within, state].filter(Boolean).join(", "),
    center: { lat: Number(h.lat), lng: Number(h.lon) },
    ...(rings ? { rings } : {}),
  };
}

function outline(g: AreaHit["geojson"]): Rings | undefined {
  const raw = g?.type === "Polygon" ? (g.coordinates as Rings) : g?.type === "MultiPolygon" ? (g.coordinates as Rings[]).flat() : undefined;
  if (!raw?.length) return undefined;
  let rings = raw;
  for (const meters of [15, 40, 120, 400]) {
    if (rings.reduce((n, r) => n + r.length, 0) <= MAX_VERTICES) break;
    rings = raw.map((r) => simplifyRing(r, meters));
  }
  return rings.filter((r) => r.length >= 4).map((r) => r.map(([lng, lat]) => [Number(lng.toFixed(5)), Number(lat.toFixed(5))] as [number, number]));
}

/**
 * Geocodes a place named as the search area ("Capitol Hill, Denver, CO"), with its
 * outline when OpenStreetMap has one. Null when nothing is found.
 */
export async function geocodeArea(query: string): Promise<NamedArea | null> {
  const q = query.trim().replace(/\s+/g, " ");
  return cached("geocode-area", q.toLowerCase(), 30 * DAY, async () => {
    const p = new URLSearchParams({ q, format: "jsonv2", limit: "1", countrycodes: "us", addressdetails: "1", polygon_geojson: "1", polygon_threshold: "0.0001" });
    const hits = await polite(() => fetchJson<AreaHit[]>("Nominatim", `https://nominatim.openstreetmap.org/search?${p}`));
    return hits[0] ? toNamedArea(hits[0]) : null;
  });
}
