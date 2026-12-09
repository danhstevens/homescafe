import { cached, DAY } from "../cache.ts";
import { bboxOf, distanceToPath, expand, GridIndex, tilesFor, type BBox, type LatLng } from "../geo.ts";
import { fetchJson, semaphore, singleFlight } from "./http.ts";

/**
 * Busy roads from the Census TIGERweb service: primary roads (interstates and other
 * limited-access highways) and secondary roads (US/state highways and major routes).
 * Used as an honest proxy for traffic noise, never presented as a noise measurement.
 */
const TIGER = "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Transportation/MapServer";
const LAYERS = [{ id: 2, kind: "highway" }, { id: 6, kind: "major road" }] as const;
const TILE = 0.1;
const gate = semaphore(3);
const once = singleFlight<Road[]>();

type Road = { name: string; kind: string; bbox: BBox; path: LatLng[] };
type EsriResponse = { features?: { attributes: { NAME?: string | null }; geometry?: { paths: [number, number][][] } }[]; exceededTransferLimit?: boolean; error?: { message: string } };

async function loadLayer(layer: (typeof LAYERS)[number], b: BBox): Promise<Road[]> {
  const out: Road[] = [];
  for (let offset = 0; offset < 20_000; offset += 2000) {
    const p = new URLSearchParams({
      geometry: JSON.stringify({ xmin: b.minLng, ymin: b.minLat, xmax: b.maxLng, ymax: b.maxLat, spatialReference: { wkid: 4326 } }),
      geometryType: "esriGeometryEnvelope", inSR: "4326", spatialRel: "esriSpatialRelIntersects",
      where: "1=1", outFields: "NAME", returnGeometry: "true", outSR: "4326", geometryPrecision: "5",
      resultOffset: String(offset), resultRecordCount: "2000", f: "json",
    });
    const res = await gate(() => fetchJson<EsriResponse>("Census TIGERweb", `${TIGER}/${layer.id}/query?${p}`, { timeoutMs: 30_000 }));
    if (res.error) throw new Error(`TIGERweb: ${res.error.message}`);
    for (const f of res.features ?? []) {
      for (const raw of f.geometry?.paths ?? []) {
        const pts = raw.map(([lng, lat]) => ({ lat, lng }));
        // Short pieces keep each bounding box tight for the grid index.
        for (let i = 0; i < pts.length - 1 || i === 0; i += 15) {
          const path = pts.slice(i, i + 16);
          if (path.length) out.push({ name: f.attributes.NAME ?? "", kind: layer.kind, bbox: bboxOf(path)!, path });
        }
      }
    }
    if (!res.exceededTransferLimit) break;
  }
  return out;
}

function loadTile(key: string, b: BBox): Promise<Road[]> {
  return once(key, () => cached("roads", key, 30 * DAY, async () => (await Promise.all(LAYERS.map((l) => loadLayer(l, b)))).flat()));
}

export type RoadDistance = { meters: number; name: string; kind: string } | null;

/** Distance from each point to the nearest busy road, searching up to `maxMeters`. null = none that close. */
export async function nearestBusyRoad(points: LatLng[], maxMeters = 1600): Promise<RoadDistance[]> {
  const bb = bboxOf(points);
  if (!bb) return [];
  const tiles = await Promise.all(tilesFor(expand(bb, maxMeters), TILE).map((t) => loadTile(t.key, t.bbox)));
  const cell = 0.01; // ~1 km
  const index = new GridIndex<Road>(cell);
  for (const r of tiles.flat()) index.add(r.bbox, r);
  const rings = Math.ceil(maxMeters / 1000) + 1;
  return points.map((p) => {
    let best: RoadDistance = null;
    for (const r of new Set(index.near(p, rings))) {
      const d = distanceToPath(p, r.path);
      if (d <= maxMeters && (!best || d < best.meters)) best = { meters: d, name: r.name, kind: r.kind };
    }
    return best;
  });
}
