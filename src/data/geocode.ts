import { cached, DAY } from "../cache.ts";
import type { LatLng } from "../geo.ts";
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
