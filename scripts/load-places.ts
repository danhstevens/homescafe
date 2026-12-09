// Loads an `osmium export -f geojsonseq` file of places into SQLite with an R*Tree index.
//   bun scripts/load-places.ts places.geojsonseq data/places.sqlite
import { Database } from "bun:sqlite";
import { unlinkSync } from "node:fs";
import { categorize } from "../src/data/places.ts";

const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error("usage: load-places.ts <in.geojsonseq> <out.sqlite>");
try { unlinkSync(output); } catch {}

const db = new Database(output, { create: true });
db.exec("PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF;");
db.exec("CREATE TABLE places (id INTEGER PRIMARY KEY, cat TEXT NOT NULL, name TEXT NOT NULL)");
db.exec("CREATE VIRTUAL TABLE places_box USING rtree(id, min_lat, max_lat, min_lng, max_lng)");
const insPlace = db.query("INSERT INTO places (id, cat, name) VALUES (?, ?, ?)");
const insBox = db.query("INSERT INTO places_box (id, min_lat, max_lat, min_lng, max_lng) VALUES (?, ?, ?, ?, ?)");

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
let batch: [string, string, [number, number, number, number]][] = [];
const flush = db.transaction((rows: typeof batch) => {
  for (const [cat, name, b] of rows) {
    id++;
    insPlace.run(id, cat, name);
    insBox.run(id, b[0], b[1], b[2], b[3]);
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
  batch.push([cat, f.properties.name ?? "", b]);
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
console.log(`loaded ${id} places (${skipped} skipped)`, counts);
