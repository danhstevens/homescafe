/**
 * Loads the free map data a first search in a big metro would otherwise wait on: FEMA flood
 * zones, busy roads (Census TIGER) and school district boundaries, cached 30 days. Costs no
 * RentCast requests. Run it on the server so its cache is the one warmed:
 *   bun scripts/warm.ts                 every metro below
 *   bun scripts/warm.ts Houston Cupertino   just the metros whose names include these
 * Rerun within the 30 days to keep them warm; tiles already cached are skipped for free.
 */
import { districtsAt } from "../src/data/districts.ts";
import { floodStatus } from "../src/data/flood.ts";
import { nearestBusyRoad } from "../src/data/roads.ts";
import type { LatLng } from "../src/geo.ts";

/** The built-up core of each metro: [south, west, north, east]. */
const METROS: Record<string, [number, number, number, number]> = {
  "New York": [40.49, -74.26, 40.92, -73.7],
  "Los Angeles": [33.7, -118.67, 34.34, -118.15],
  Chicago: [41.64, -87.94, 42.03, -87.52],
  Houston: [29.52, -95.79, 30.11, -95.01],
  Phoenix: [33.29, -112.32, 33.72, -111.75],
  Philadelphia: [39.87, -75.28, 40.14, -74.96],
  "San Antonio": [29.22, -98.81, 29.73, -98.28],
  "San Diego": [32.53, -117.28, 33.11, -116.91],
  "Dallas-Fort Worth": [32.62, -97.45, 33.02, -96.55],
  Austin: [30.1, -97.94, 30.52, -97.56],
  Jacksonville: [30.1, -81.9, 30.59, -81.39],
  // The Bay Area in full, not just its two biggest cities.
  "South Bay (Cupertino, San Jose, Palo Alto)": [37.12, -122.2, 37.48, -121.59],
  "Peninsula (San Mateo, Redwood City)": [37.45, -122.52, 37.7, -122.2],
  "San Francisco": [37.7, -122.52, 37.83, -122.35],
  "East Bay (Oakland, Berkeley, Fremont)": [37.48, -122.33, 37.92, -121.9],
  "Tri-Valley (Pleasanton, Dublin, San Ramon)": [37.62, -122.0, 37.85, -121.72],
  Columbus: [39.81, -83.2, 40.16, -82.77],
  Charlotte: [35.01, -81.01, 35.4, -80.65],
  Seattle: [47.49, -122.44, 47.74, -122.24],
  Denver: [39.61, -105.11, 39.91, -104.6],
  Nashville: [35.97, -87.05, 36.4, -86.52],
  Boston: [42.23, -71.19, 42.4, -70.99],
  Atlanta: [33.65, -84.55, 33.89, -84.29],
  Miami: [25.55, -80.45, 26.0, -80.1],
  Portland: [45.43, -122.84, 45.65, -122.47],
  "Las Vegas": [36.0, -115.35, 36.33, -115.04],
  Minneapolis: [44.89, -93.33, 45.05, -93.19],
  Tampa: [27.87, -82.65, 28.17, -82.36],
  Orlando: [28.35, -81.51, 28.62, -81.23],
  Raleigh: [35.72, -78.82, 35.97, -78.52],
  Washington: [38.79, -77.12, 38.99, -76.91],
  "New Orleans": [29.88, -90.14, 30.07, -89.89],
};

const wanted = process.argv.slice(2);
const names = wanted.length ? Object.keys(METROS).filter((n) => wanted.some((w) => n.toLowerCase().includes(w.toLowerCase()))) : Object.keys(METROS);
if (!names.length) throw new Error(`No metro matches ${wanted.join(", ")}. Known: ${Object.keys(METROS).join(", ")}`);

let failed = 0;
for (const name of names) {
  const [s, w, n, e] = METROS[name]!;
  // The corners are enough: each source loads every tile covering their box.
  const corners: LatLng[] = [{ lat: s, lng: w }, { lat: n, lng: e }];
  const t0 = Date.now();
  const parts = await Promise.allSettled([floodStatus(corners), nearestBusyRoad(corners), districtsAt(corners)]);
  const errs = parts.flatMap((p, i) => (p.status === "rejected" ? [`${["flood", "roads", "districts"][i]}: ${p.reason instanceof Error ? p.reason.message : p.reason}`] : []));
  failed += errs.length;
  console.log(`${name}: ${((Date.now() - t0) / 1000).toFixed(1)} s${errs.length ? `; failed ${errs.join("; ")}` : ""}`);
}
console.log(failed ? `${failed} source(s) failed; rerun to retry them (cached tiles are skipped).` : "All warm.");
process.exit(failed ? 1 : 0);
