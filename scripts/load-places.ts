// Loads an `osmium export -f geojsonseq` file of places into SQLite with an R*Tree index,
// plus simplified outlines for areas big enough that their bounding box would mislead.
//   bun scripts/load-places.ts places.geojsonseq data/places.sqlite
import { Database } from "bun:sqlite";
import { unlinkSync } from "node:fs";
import { categorize, encodeRings } from "../src/data/places.ts";
import { simplifyRing } from "../src/geo.ts";

const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error("usage: load-places.ts <in.geojsonseq> <out.sqlite>");
try { unlinkSync(output); } catch {}

const db = new Database(output, { create: true });
db.exec("PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF;");
db.exec("CREATE TABLE places (id INTEGER PRIMARY KEY, cat TEXT NOT NULL, name TEXT NOT NULL)");
db.exec("CREATE VIRTUAL TABLE places_box USING rtree(id, min_lat, max_lat, min_lng, max_lng)");
const insPlace = db.query("INSERT INTO places (id, cat, name) VALUES (?, ?, ?)");
const insBox = db.query("INSERT INTO places_box (id, min_lat, max_lat, min_lng, max_lng) VALUES (?, ?, ?, ?, ?)");
db.exec("CREATE TABLE places_shape (id INTEGER PRIMARY KEY, rings BLOB NOT NULL)");
const insShape = db.query("INSERT INTO places_shape (id, rings) VALUES (?, ?)");

// Areas under ~50 m across keep just their box; the error is smaller than a lot.
const MIN_SIDE_M = 50;
const TOLERANCE_M = 5;
type Ring = [number, number][];
function outline(g: Geometry, b: [number, number, number, number]): Uint8Array | null {
  const polys = g.type === "Polygon" ? [g.coordinates as Ring[]] : g.type === "MultiPolygon" ? (g.coordinates as Ring[][]) : null;
  if (!polys) return null;
  const tall = (b[1] - b[0]) * 111_320;
  const wide = (b[3] - b[2]) * 111_320 * Math.cos(((b[0] + b[1]) / 2) * Math.PI / 180);
  if (Math.max(tall, wide) < MIN_SIDE_M) return null;
  const rings = polys.flat().map((r) => simplifyRing(r, TOLERANCE_M)).filter((r) => r.length >= 4);
  return rings.length ? encodeRings(rings) : null;
}

type Geometry = { type: string; coordinates: unknown };
function bbox(g: Geometry): [number, number, number, number] | null {
  let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
  const walk = (c: unknown) => {
    if (Array.isArray(c) && typeof c[0] === "number") {
      const [lng, lat] = c as [number, number];
      minLat = Math.min(minLat, lat); maxLat = Math.max(maxLat, lat);
      minLng = Math.min(minLng, lng); maxLng = Math.max(maxLng, lng);
    } else if (Array.isArray(c)) c.forEach(walk);
  };
  walk(g.coordinates);
  return Number.isFinite(minLat) ? [minLat, maxLat, minLng, maxLng] : null;
}

let id = 0, skipped = 0;
const counts: Record<string, number> = {};
let shapes = 0;
let batch: [string, string, [number, number, number, number], Uint8Array | null][] = [];
const flush = db.transaction((rows: typeof batch) => {
  for (const [cat, name, b, shape] of rows) {
    id++;
    insPlace.run(id, cat, name);
    insBox.run(id, b[0], b[1], b[2], b[3]);
    if (shape) { insShape.run(id, shape); shapes++; }
  }
});

const decoder = new TextDecoder();
let buf = "";
const handle = (line: string) => {
  line = line.replace(/^\x1e/, "").trim();
  if (!line) return;
  const f = JSON.parse(line) as { geometry: Geometry; properties: Record<string, string> };
  const cat = categorize(f.properties);
  const b = f.geometry && bbox(f.geometry);
  if (!cat || !b) { skipped++; return; }
  counts[cat] = (counts[cat] ?? 0) + 1;
  batch.push([cat, f.properties.name ?? "", b, outline(f.geometry, b)]);
  if (batch.length >= 5000) { flush(batch); batch = []; }
};
for await (const chunk of Bun.file(input).stream()) {
  buf += decoder.decode(chunk, { stream: true });
  const lines = buf.split("\n");
  buf = lines.pop()!;
  lines.forEach(handle);
}
handle(buf);
flush(batch);
db.exec("CREATE INDEX places_cat ON places(cat)");
db.exec("ANALYZE");
db.close();
console.log(`loaded ${id} places, ${shapes} with outlines (${skipped} skipped)`, counts);
