import { cached, DAY } from "../cache.ts";
import { bboxOf, inBBox, inRings, tilesFor, type BBox, type LatLng } from "../geo.ts";
import { fetchJson, semaphore, singleFlight } from "./http.ts";

/**
 * FEMA National Flood Hazard Layer. We pull flood-zone polygons per 0.1° tile
 * (cached 30 days) and test points locally, instead of one slow query per home.
 * A point outside every mapped panel is "unmapped", which is unknown, not safe.
 * FEMA's server drops a share of new connections on a bad day, and one lost tile would
 * leave every home in the search unchecked, so each request gets two more tries.
 */
const NFHL = "https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer";
const TILE = 0.1;
const ZONE_SIMPLIFY_DEG = 0.00005;
/** The cache namespace for flood tiles; versioned when what a tile holds changes. */
export const FLOOD_CACHE = "flood-v2";
const gate = semaphore(3);
const once = singleFlight<FloodTile>();

type Poly = { zone: string; subtype: string | null; sfha: boolean; bbox: BBox; rings: [number, number][][] };
type Panel = { id: string; effective: number | null; bbox: BBox; rings: [number, number][][] };
type FloodTile = { zones: Poly[]; panels: Panel[] };

type EsriFeature = { attributes: Record<string, string | number | null>; geometry?: { rings: [number, number][][] } };
type EsriResponse = { features?: EsriFeature[]; exceededTransferLimit?: boolean; error?: { message: string } };

async function queryAll(layer: number, b: BBox, where: string, fields: string, precision: number, simplify?: number): Promise<EsriFeature[]> {
  const out: EsriFeature[] = [];
  for (let offset = 0; offset < 20_000; offset += 1000) {
    const p = new URLSearchParams({
      geometry: JSON.stringify({ xmin: b.minLng, ymin: b.minLat, xmax: b.maxLng, ymax: b.maxLat, spatialReference: { wkid: 4326 } }),
      geometryType: "esriGeometryEnvelope", inSR: "4326", spatialRel: "esriSpatialRelIntersects",
      where, outFields: fields, returnGeometry: "true", outSR: "4326", geometryPrecision: String(precision),
      orderByFields: "OBJECTID", resultOffset: String(offset), resultRecordCount: "1000", f: "json",
      ...(simplify ? { maxAllowableOffset: String(simplify) } : {}),
    });
    const res = await gate(() => fetchJson<EsriResponse>("FEMA NFHL", `${NFHL}/${layer}/query?${p}`, { timeoutMs: 45_000, retries: 2 }));
    if (res.error) throw new Error(`FEMA NFHL: ${res.error.message}`);
    out.push(...(res.features ?? []));
    if (!res.exceededTransferLimit && (res.features?.length ?? 0) < 1000) break;
  }
  return out;
}

const ringsBBox = (rings: [number, number][][]) => bboxOf(rings.flat().map(([lng, lat]) => ({ lat, lng })))!;

function loadTile(key: string, b: BBox): Promise<FloodTile> {
  return once(key, () => cached(FLOOD_CACHE, key, 30 * DAY, async () => {
    const [zones, panels] = await Promise.all([
      // Zone outlines simplified to within ~5 m (about how precisely a listing's address is placed).
      // At full detail a tile in New Orleans is 25 MB and over a million points, and FEMA's server
      // often fails the query; simplified it's under 1 MB.
      queryAll(28, b, "SFHA_TF='T' OR ZONE_SUBTY LIKE '0.2 PCT%'", "FLD_ZONE,ZONE_SUBTY,SFHA_TF", 6, ZONE_SIMPLIFY_DEG),
      queryAll(3, b, "1=1", "FIRM_PAN,EFF_DATE", 5),
    ]);
    return {
      zones: zones.filter((f) => f.geometry?.rings?.length).map((f) => ({
        zone: String(f.attributes.FLD_ZONE ?? ""),
        subtype: (f.attributes.ZONE_SUBTY as string | null) ?? null,
        sfha: f.attributes.SFHA_TF === "T",
        bbox: ringsBBox(f.geometry!.rings),
        rings: f.geometry!.rings,
      })),
      panels: panels.filter((f) => f.geometry?.rings?.length).map((f) => ({
        id: String(f.attributes.FIRM_PAN ?? ""),
        effective: typeof f.attributes.EFF_DATE === "number" ? f.attributes.EFF_DATE : null,
        bbox: ringsBBox(f.geometry!.rings),
        rings: f.geometry!.rings,
      })),
    };
  }));
}

export type FloodStatus =
  | { kind: "high"; zone: string; panel?: string }
  | { kind: "moderate"; zone: string; panel?: string }
  | { kind: "minimal"; panel: string }
  | { kind: "unmapped" };

export async function floodStatus(points: LatLng[]): Promise<FloodStatus[]> {
  const bb = bboxOf(points);
  if (!bb) return [];
  const tiles = await Promise.all(tilesFor(bb, TILE).map((t) => loadTile(t.key, t.bbox)));
  const zones = tiles.flatMap((t) => t.zones);
  const panels = tiles.flatMap((t) => t.panels);
  return points.map((p): FloodStatus => {
    const panel = panels.find((x) => inBBox(p, x.bbox) && inRings(p, x.rings));
    const hits = zones.filter((z) => inBBox(p, z.bbox) && inRings(p, z.rings));
    const high = hits.find((z) => z.sfha);
    if (high) return { kind: "high", zone: high.zone, panel: panel?.id };
    const mod = hits[0];
    if (mod) return { kind: "moderate", zone: mod.zone, panel: panel?.id };
    if (panel) return { kind: "minimal", panel: panel.id };
    return { kind: "unmapped" };
  });
}
