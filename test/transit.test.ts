// Transit: there are no transit times, so a transit commute is never a pass or a guess.
// A rail station nearby is the honest stand-in, labeled as one.
import { expect, spyOn, test } from "bun:test";
import { cachePut, DAY } from "../src/cache.ts";
import type { Listing } from "../src/data/rentcast.ts";
import { enrich } from "../src/engine/enrich.ts";
import { evaluate } from "../src/engine/evaluate.ts";
import { normalizeLedger } from "../src/engine/ledger.ts";
import { relaxations } from "../src/engine/relax.ts";
import { bboxOf, expand, M_PER_MILE, tilesFor } from "../src/geo.ts";

const TRANSIT = normalizeLedger([
  { label: "Under 40 min to downtown by train", tier: "computed", mode: "filter", check: { kind: "commute", to: "Union Station, Denver, CO", maxMinutes: 40, mode: "transit", rushHour: false } },
]);
const ID = TRANSIT[0]!.id;
const home = (id: string, latitude: number, longitude: number): Listing => ({ id, formattedAddress: id, latitude, longitude, price: 500_000 });

/** Stands in for the OpenStreetMap places of an area: every map tile the lookup will ask for. */
function mapStations(homes: Listing[], stations: { name: string; lat: number; lng: number }[]) {
  const area = expand(bboxOf(homes.map((h) => ({ lat: h.latitude!, lng: h.longitude! })))!, 5 * M_PER_MILE);
  for (const t of tilesFor(area, 0.2)) {
    const inside = stations.filter((s) => s.lat >= t.bbox.minLat && s.lat < t.bbox.maxLat && s.lng >= t.bbox.minLng && s.lng < t.bbox.maxLng);
    cachePut("places", `rail_station|${t.key}`, inside.map((s) => ({ name: s.name, bbox: { minLat: s.lat, maxLat: s.lat, minLng: s.lng, maxLng: s.lng } })), DAY);
  }
}

test("a transit commute stays unverified, and its receipt names the nearest rail station instead of a travel time", async () => {
  const quiet = spyOn(console, "log").mockImplementation(() => {});
  const homes = [home("by-the-station", 39.7530, -105.0001), home("out-east", 39.7530, -104.8)];
  mapStations(homes, [{ name: "Union Station", lat: 39.7527, lng: -105.0001 }]);

  const en = await enrich(homes, TRANSIT, undefined, 1000);
  quiet.mockRestore();
  expect(en.computed.get(ID)!.get("by-the-station")).toEqual({
    criterionId: ID, status: "unknown", value: undefined,
    evidence: "Transit times aren't available. Nearest rail station: Union Station, 109 ft straight line (OpenStreetMap)",
  });
  expect(en.computed.get(ID)!.get("out-east")!.evidence).toBe("Transit times aren't available. No rail station mapped within 5 mi (OpenStreetMap)");

  // Unknown is not a pass: neither home is confirmed, and neither is waiting on a check that will finish later.
  const rows = evaluate(homes, TRANSIT, "buy", { computed: en.computed, pending: en.pending });
  expect(rows.map((e) => [e.misses, e.unverified, e.unchecked])).toEqual([[[], [ID], []], [[], [ID], []]]);
  expect(en.pending.has(ID)).toBe(false);
  expect(relaxations(rows, TRANSIT, "buy", new Set())).toEqual([]); // nothing to loosen: no time was measured
});

test("with no station data either, the receipt is the ledger's plain note", async () => {
  const quiet = [spyOn(console, "log").mockImplementation(() => {}), spyOn(console, "error").mockImplementation(() => {})];
  const homes = [home("in-seattle", 47.6, -122.33)]; // no tiles stored here, and the network is off
  const en = await enrich(homes, TRANSIT, undefined, 1000);
  quiet.forEach((q) => q.mockRestore());
  const [row] = evaluate(homes, TRANSIT, "buy", { computed: en.computed, pending: en.pending });
  expect(row!.receipts[0]).toEqual({ criterionId: ID, status: "unknown", evidence: "Transit times aren't available, so this can't be checked; a rail station nearby is the closest stand-in" });
  expect(row!.unchecked).toEqual([]);
});

test("a place can stand in for something judged, and the ledger says it is a stand-in", () => {
  const [transit, walkable, park, named] = normalizeLedger([
    { label: "Good transit", tier: "judged", mode: "preference", check: { kind: "near", place: "rail_station", withinMiles: 0.5 } },
    { label: "Walkable", tier: "judged", mode: "preference", check: { kind: "near", place: "grocery", withinMiles: 0.5 }, proxy: "A grocery store you can walk to" },
    { label: "Near a park", tier: "listed", mode: "preference", check: { kind: "near", place: "park", withinMiles: 1 } },
    { label: "Near a park", tier: "computed", mode: "preference", check: { kind: "near", place: "park", withinMiles: 1 } },
  ]);
  expect(transit).toMatchObject({ tier: "judged", proxy: "A train or light rail station within 0.5 mi", method: "Nearest mapped train or light rail station, straight-line (OpenStreetMap)" });
  expect(walkable).toMatchObject({ tier: "judged", proxy: "A grocery store you can walk to" });
  // Asked for plainly, a place is a measurement, whatever tier the model wrote.
  expect(park).toMatchObject({ tier: "computed" });
  expect(park!.proxy).toBeUndefined();
  expect(named!.tier).toBe("computed");
});
