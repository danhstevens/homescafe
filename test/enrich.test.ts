// The computed checks: what each receipt says for commute, distance, places, flood and busy
// roads, and what a search answers when a source is slow, down or doesn't know.
import { FLOOD_CACHE } from "../src/data/flood.ts";
import { afterEach, expect, spyOn, test } from "bun:test";
import { cachePut, DAY } from "../src/cache.ts";
import type { Listing } from "../src/data/rentcast.ts";
import { enrich } from "../src/engine/enrich.ts";
import { normalizeLedger, type CriterionInput } from "../src/engine/ledger.ts";
import { bboxOf, expand, M_PER_MILE, tilesFor, type LatLng } from "../src/geo.ts";
import { stubNet } from "./net-stub.ts";

const UNION = { lat: 39.7527, lng: -105.0001, label: "Union Station, Denver" };
const home = (id: string, lat: number, lng: number): Listing => ({ id, formattedAddress: id, latitude: lat, longitude: lng });
/** A home due north of Union Station. */
const north = (id: string, km: number) => home(id, UNION.lat + km / 111.2, UNION.lng);

let net: ReturnType<typeof stubNet> | undefined;
let quiet: { mockRestore(): void }[] = [];
afterEach(() => { net?.restore(); net = undefined; quiet.forEach((q) => q.mockRestore()); quiet = []; });
const hush = () => { quiet = [spyOn(console, "log").mockImplementation(() => {}), spyOn(console, "error").mockImplementation(() => {})]; };

/** What the geocoder would answer for a destination, so the test needs no request for it. */
const know = (query: string, place: typeof UNION | null) => cachePut("geocode", `${query.toLowerCase()}|`, place, DAY);

async function check(homes: Listing[], criterion: CriterionInput["check"], budgetMs = 1000) {
  hush();
  const ledger = normalizeLedger([{ label: "It", tier: "computed", mode: "filter", check: criterion }]);
  const en = await enrich(homes, ledger, undefined, budgetMs);
  const got = en.computed.get("it");
  return { en, receipt: (id: string) => got?.get(id), size: () => en.computed.get("it")?.size ?? 0 };
}

/** A router that answers with these minutes per home id, read from the coordinates it's asked about. */
function router(minutes: (origin: LatLng) => number | null, opts: { stallAfter?: number } = {}) {
  let release = () => {};
  let seen = 0;
  const stub = stubNet((url) => {
    if (url.host !== "router.project-osrm.org") return undefined;
    const coords = url.pathname.split("/").pop()!.split(";").map((c) => { const [lng, lat] = c.split(",").map(Number); return { lat: lat!, lng: lng! }; });
    const durations = coords.map((c, i) => [i === coords.length - 1 ? 0 : (minutes(c) == null ? null : minutes(c)! * 60)]);
    const answer = Response.json({ code: "Ok", durations });
    if (opts.stallAfter != null && ++seen > opts.stallAfter) return new Promise<Response>((r) => { release = () => r(answer); });
    return answer;
  });
  return { stub, release: () => release() };
}

test("slow routing answers for the closest homes first and says the rest are still coming", async () => {
  know("Union Station, Denver, CO", UNION);
  // 120 homes 1 to 4 km out, listed farthest first, and one 150 km away.
  const near = Array.from({ length: 120 }, (_, i) => north(`n${i}`, 4 - i * 0.025));
  const homes = [...near, north("far", 150)];
  const r = router(() => 12, { stallAfter: 1 });
  net = r.stub;

  const { en, receipt, size } = await check(homes, { kind: "commute", to: "Union Station, Denver, CO", maxMinutes: 30, mode: "drive", rushHour: false }, 60);

  // Provably too far for a 30 (+10, the next relaxation) minute drive: settled without asking the router.
  expect(receipt("far")).toMatchObject({ status: "missed" });
  expect(receipt("far")!.evidence).toStartWith("At least");
  // Routed a hundred at a time, closest first: the batch that came back holds the nearest homes.
  expect(net.calls.map((c) => c.url.pathname.split(";").length - 1).sort()).toEqual([100, 20].sort());
  expect(receipt("n119")).toMatchObject({ status: "met", value: 12, evidence: "12 min drive, free-flow (OSRM)" });
  expect(receipt("n0")).toBeUndefined();
  expect(en.pending.get("it")).toBe("Still checking routing: 101 of 121 homes done; ask again in a minute for the rest");
  expect(en.methods.get("it")).toBe("Drive time to Union Station, Denver from OpenStreetMap routing (OSRM), free-flow (no traffic)");
  expect(en.anchors.get("it")).toEqual(UNION);

  // Results that land after the answer went out don't change it.
  r.release();
  await Bun.sleep(10);
  expect(size()).toBe(101);
});

test("a rush-hour commute is the free-flow time scaled up, and says it's an estimate", async () => {
  know("Union Station, Denver, CO", UNION);
  net = router((o) => (o.lat > UNION.lat + 0.02 ? 24 : 20)).stub;
  const { en, receipt } = await check([north("close", 2.011), north("farther", 3.017)] /* off the grid of homes routed above: routes are cached */, { kind: "commute", to: "Union Station, Denver, CO", maxMinutes: 30, mode: "drive", rushHour: true });
  expect(receipt("close")).toEqual({ criterionId: "it", status: "met", value: 27, evidence: "~27 min at rush hour (20 min free-flow × 1.35, estimate)" });
  expect(receipt("farther")).toMatchObject({ status: "missed", evidence: "~32 min at rush hour (24 min free-flow × 1.35, estimate)" });
  expect(en.methods.get("it")).toBe("Drive time to Union Station, Denver from OpenStreetMap routing (OSRM); free-flow × 1.35 as a rush-hour estimate, not live traffic");
});

test("a home the router finds no route for is unknown; a router that's down leaves the check unrun with the reason", async () => {
  know("Union Station, Denver, CO", UNION);
  net = router(() => null).stub;
  const none = await check([north("island", 2.213)], { kind: "commute", to: "Union Station, Denver, CO", maxMinutes: 30, mode: "drive", rushHour: false });
  expect(none.receipt("island")).toMatchObject({ status: "unknown", evidence: "No route found" });
  net.restore();

  net = stubNet((url) => (url.host === "router.project-osrm.org" ? new Response("busy", { status: 503 }) : undefined));
  const down = await check([north("unrouted", 2.417)], { kind: "commute", to: "Union Station, Denver, CO", maxMinutes: 30, mode: "drive", rushHour: false });
  expect(down.en.pending.get("it")).toBe("Couldn't reach routing right now");
});

test("a destination the map doesn't know leaves the check unrun and says which place wasn't found", async () => {
  know("Nowhere Special, Denver, CO", null);
  for (const kind of ["commute", "distance"] as const) {
    const criterion = kind === "commute"
      ? { kind, to: "Nowhere Special, Denver, CO", maxMinutes: 30, mode: "drive" as const, rushHour: false }
      : { kind, to: "Nowhere Special, Denver, CO", withinMiles: 2 };
    const { en, size } = await check([north("a", 1)], criterion);
    expect(en.pending.get("it")).toBe('Couldn\'t find "Nowhere Special, Denver, CO" on the map');
    expect(size()).toBe(0);
  }
});

test("distance to a named place is a straight line from the geocoded point", async () => {
  know("Union Station, Denver, CO", UNION);
  const { en, receipt } = await check([north("near", 1.6), north("beyond", 4)], { kind: "distance", to: "Union Station, Denver, CO", withinMiles: 2 });
  expect(receipt("near")).toMatchObject({ status: "met", evidence: "1.0 mi away, straight line" });
  expect(receipt("near")!.value).toBeCloseTo(0.994, 2);
  expect(receipt("beyond")).toMatchObject({ status: "missed", evidence: "2.5 mi away, straight line" });
  expect(en.methods.get("it")).toBe("Straight-line distance to Union Station, Denver (OpenStreetMap)");
});

/** Stands in for a source's area data: the same content in every map tile the lookup will read. */
function seedTiles(ns: string, size: number, around: LatLng[], reachMeters: number, value: unknown, prefix = "") {
  for (const t of tilesFor(expand(bboxOf(around)!, reachMeters), size)) cachePut(ns, `${prefix}${t.key}`, value, DAY);
}

test("near a kind of place: the nearest one mapped, by name and distance, or that none is mapped", async () => {
  const homes = [home("by-the-park", 36.05, -115.05), home("a-mile-off", 36.05, -115.032), home("nothing-near", 36.05, -114.9)];
  const point = (name: string, lat: number, lng: number) => ({ name, bbox: { minLat: lat, maxLat: lat, minLng: lng, maxLng: lng } });
  seedTiles("places", 0.2, homes.map((h) => ({ lat: h.latitude!, lng: h.longitude! })), 2.5 * M_PER_MILE, [point("Sunset Park", 36.0505, -115.05), point("", 36.2, -115.3)], "park|");

  const { receipt } = await check(homes, { kind: "near", place: "park", withinMiles: 0.5 });
  expect(receipt("by-the-park")).toMatchObject({ status: "met", evidence: "Sunset Park, 182 ft straight line (OpenStreetMap)" });
  expect(receipt("a-mile-off")).toMatchObject({ status: "missed", evidence: "Sunset Park, 1.0 mi straight line (OpenStreetMap)" });
  // The search reaches past the limit (so a relaxation can be priced), then gives up.
  expect(receipt("nothing-near")).toMatchObject({ status: "missed", evidence: "No park mapped within 1.5 mi (OpenStreetMap)" });
});

test("flood: high risk fails, moderate risk passes unless asked to avoid it, and unmapped land is unknown", async () => {
  const sq = (minLng: number, minLat: number, maxLng: number, maxLat: number) => {
    const rings = [[[minLng, minLat], [maxLng, minLat], [maxLng, maxLat], [minLng, maxLat], [minLng, minLat]]];
    return { rings, bbox: { minLat, maxLat, minLng, maxLng } };
  };
  const homes = [home("in-the-floodway", 30.42, -91.18), home("on-the-fringe", 30.45, -91.15), home("high-ground", 30.48, -91.12), home("unmapped", 30.48, -91.02)];
  seedTiles(FLOOD_CACHE, 0.1, homes.map((h) => ({ lat: h.latitude!, lng: h.longitude! })), 0, {
    zones: [
      { zone: "AE", subtype: "FLOODWAY", sfha: true, ...sq(-91.19, 30.41, -91.17, 30.43) },
      { zone: "X", subtype: "0.2 PCT ANNUAL CHANCE FLOOD HAZARD", sfha: false, ...sq(-91.16, 30.44, -91.14, 30.46) },
    ],
    panels: [{ id: "22033C0245F", effective: null, ...sq(-91.2, 30.4, -91.1, 30.5) }],
  });

  const high = await check(homes, { kind: "flood", avoid: "high" });
  expect(high.receipt("in-the-floodway")).toMatchObject({ status: "missed", evidence: "In FEMA high-risk flood zone AE (FEMA NFHL)" });
  expect(high.receipt("on-the-fringe")).toMatchObject({ status: "met", evidence: "Zone X, moderate risk (0.2% annual chance), outside the high-risk zone (FEMA NFHL)" });
  expect(high.receipt("high-ground")).toMatchObject({ status: "met", evidence: "Outside mapped flood zones, panel 22033C0245F (FEMA NFHL)" });
  expect(high.receipt("unmapped")).toMatchObject({ status: "unknown", evidence: "No FEMA flood map covers this spot" });

  const moderate = await check(homes, { kind: "flood", avoid: "moderate" });
  expect(moderate.receipt("on-the-fringe")!.status).toBe("missed");
  expect(moderate.receipt("high-ground")!.status).toBe("met");
});


const spot = (name: string, lat: number, lng: number) => ({ name, bbox: { minLat: lat, maxLat: lat, minLng: lng, maxLng: lng } });

test("near a chain: only its branches count, and the ledger says which mapped names it was read as", async () => {
  // A King Soopers next door to both homes; the Trader Joe's is 0.4 mi from one and 5 mi from the other.
  const homes = [home("by-trader-joes", 36.45, -115.45), home("across-town", 36.45, -115.36)];
  seedTiles("places", 0.2, homes.map((h) => ({ lat: h.latitude!, lng: h.longitude! })), 2.5 * M_PER_MILE, [
    spot("King Soopers", 36.4501, -115.45), spot("King Soopers", 36.4501, -115.36), spot("", 36.45, -115.4501),
    spot("Trader Joe's", 36.4558, -115.45), spot("Trader Joe’s Wine Shop", 36.6, -115.7),
  ], "grocery|");

  const { en, receipt } = await check(homes, { kind: "near", place: "grocery", withinMiles: 1, name: "trader joes" });
  // Every branch is "Trader Joe's", so the receipt says which way, and the map gets the branch.
  expect(receipt("by-trader-joes")).toMatchObject({ status: "met", evidence: "Trader Joe's, 0.4 mi north, straight line (OpenStreetMap)" });
  expect(en.branches.get("it")?.get("by-trader-joes")).toEqual({ label: "Trader Joe's", lat: 36.4558, lng: -115.45 });
  expect(en.branches.get("it")?.has("across-town")).toBe(false);
  expect(receipt("across-town")).toMatchObject({ status: "missed", evidence: 'No grocery store named "trader joes" mapped within 2.5 mi (OpenStreetMap)' });
  expect(en.methods.get("it")).toBe('Nearest mapped grocery store named "trader joes", counting Trader Joe\'s, straight-line (OpenStreetMap)');
});

test("a chain that isn't mapped near any of the homes is unknown for all of them, not a miss", async () => {
  const homes = [home("one", 36.85, -115.85), home("two", 36.85, -115.84)];
  seedTiles("places", 0.2, homes.map((h) => ({ lat: h.latitude!, lng: h.longitude! })), 2.5 * M_PER_MILE, [spot("King Soopers", 36.8501, -115.85)], "grocery|");

  // Costco is a warehouse club, which isn't one of the kinds of place in the extract; a typo lands here too.
  const { en, receipt } = await check(homes, { kind: "near", place: "grocery", withinMiles: 1, name: "Costco" });
  const none = 'No grocery store named "Costco" is mapped within 2.5 mi of these homes (OpenStreetMap), so this can\'t be checked';
  expect(receipt("one")).toEqual({ criterionId: "it", status: "unknown", evidence: none, value: undefined });
  expect(receipt("two")).toMatchObject({ status: "unknown" });
  expect(en.methods.get("it")).toBe(`${none}. It may be spelled differently, or mapped as another kind of place`);
  expect(en.pending.has("it")).toBe(false);
});

test("busy roads: a home passes when no highway or major road is within the distance asked for", async () => {
  const homes = [home("on-the-highway", 43.0503, -89.45), home("back-street", 43.07, -89.45)];
  const road = { name: "US Hwy 12", kind: "highway", path: [{ lat: 43.05, lng: -89.5 }, { lat: 43.05, lng: -89.4 }] };
  seedTiles("roads", 0.1, homes.map((h) => ({ lat: h.latitude!, lng: h.longitude! })), 200, [{ ...road, bbox: bboxOf(road.path)! }]);

  const { receipt } = await check(homes, { kind: "busyRoad", minFeet: 500 });
  expect(receipt("on-the-highway")).toMatchObject({ status: "missed", evidence: "110 ft from US Hwy 12 (Census TIGER)" });
  expect(receipt("on-the-highway")!.value).toBeCloseTo(109.4, 0);
  expect(receipt("back-street")).toMatchObject({ status: "met", evidence: "No highway or major road within 500 ft (Census TIGER)" });
});

test("a source that can't be reached leaves its check unrun with the reason; nothing is guessed", async () => {
  const far = [home("in-alaska", 61.2, -149.9)]; // nothing stored here, and the network is off
  for (const [criterion, why] of [
    [{ kind: "flood", avoid: "high" }, "Couldn't reach FEMA flood maps right now"],
    [{ kind: "busyRoad", minFeet: 500 }, "Couldn't reach Census road data right now"],
    [{ kind: "near", place: "grocery", withinMiles: 1 }, "Couldn't reach OpenStreetMap places right now"],
  ] as [CriterionInput["check"], string][]) {
    const { en, size } = await check(far, criterion);
    expect(en.pending.get("it")).toBe(why);
    expect(size()).toBe(0);
  }
});
