// The outside sources, one at a time: what each is asked, how its answer is read, what a
// repeat costs (nothing), and what happens when it fails. Each test uses its own patch of
// the map, because area data is cached by map tile.
import { afterEach, expect, spyOn, test } from "bun:test";
import { floodStatus } from "../src/data/flood.ts";
import { geocode } from "../src/data/geocode.ts";
import { nearestPlaces } from "../src/data/places.ts";
import { nearestBusyRoad } from "../src/data/roads.ts";
import { travelMinutes } from "../src/data/routing.ts";
import { skipWaits, stubNet } from "./net-stub.ts";

let net: ReturnType<typeof stubNet> | undefined;
let spies: { mockRestore(): void }[] = [];
afterEach(() => { net?.restore(); net = undefined; spies.forEach((s) => s.mockRestore()); spies = []; });

const square = (minLng: number, minLat: number, maxLng: number, maxLat: number): [number, number][] =>
  [[minLng, minLat], [maxLng, minLat], [maxLng, maxLat], [minLng, maxLat], [minLng, minLat]];
const layerOf = (url: URL) => url.pathname.match(/MapServer\/(\d+)\/query$/)?.[1];
/** South edge of the map tile an ArcGIS request asks about. */
const south = (url: URL) => (JSON.parse(url.searchParams.get("geometry")!) as { ymin: number }).ymin;

// --- FEMA flood zones -----------------------------------------------------------------

test("FEMA: zones and map panels are fetched per tile and each home is tested against them", async () => {
  net = stubNet((url) => {
    if (url.host !== "hazards.fema.gov") return undefined;
    if (south(url) > 30.09) return Response.json({ features: [] }); // the tile to the north: not mapped
    return Response.json({
      features: layerOf(url) === "28"
        ? [
            { attributes: { FLD_ZONE: "AE", ZONE_SUBTY: null, SFHA_TF: "T" }, geometry: { rings: [square(-90.09, 30.01, -90.07, 30.03)] } },
            { attributes: { FLD_ZONE: "X", ZONE_SUBTY: "0.2 PCT ANNUAL CHANCE FLOOD HAZARD", SFHA_TF: "F" }, geometry: { rings: [square(-90.06, 30.04, -90.04, 30.06)] } },
            { attributes: { FLD_ZONE: "A", SFHA_TF: "T" } }, // no shape: can't be tested, so it's dropped
          ]
        : [{ attributes: { FIRM_PAN: "22071C0229F", EFF_DATE: 1475193600000 }, geometry: { rings: [square(-90.1, 30.0, -90.0, 30.1)] } }],
    });
  });
  const homes = [{ lat: 30.02, lng: -90.08 }, { lat: 30.05, lng: -90.05 }, { lat: 30.08, lng: -90.02 }, { lat: 30.15, lng: -90.05 }];

  expect(await floodStatus(homes)).toEqual([
    { kind: "high", zone: "AE", panel: "22071C0229F" },
    { kind: "moderate", zone: "X", panel: "22071C0229F" },
    { kind: "minimal", panel: "22071C0229F" },
    { kind: "unmapped" }, // outside every panel: unknown, not safe
  ]);

  // Two tiles, each asked for its flood zones (layer 28) and its map panels (layer 3).
  expect(net.calls.map((c) => layerOf(c.url)).sort()).toEqual(["28", "28", "3", "3"]);
  expect(net.queries().find((q) => q.outFields?.startsWith("FLD_ZONE"))).toMatchObject({
    where: "SFHA_TF='T' OR ZONE_SUBTY LIKE '0.2 PCT%'", outFields: "FLD_ZONE,ZONE_SUBTY,SFHA_TF",
    geometryType: "esriGeometryEnvelope", spatialRel: "esriSpatialRelIntersects", inSR: "4326", outSR: "4326",
    returnGeometry: "true", orderByFields: "OBJECTID", resultOffset: "0", resultRecordCount: "1000", f: "json",
  });

  expect((await floodStatus([homes[0]!]))[0]!.kind).toBe("high");
  expect(net.calls).toHaveLength(4); // the second look costs nothing
  expect(await floodStatus([])).toEqual([]);
});

test("FEMA: a long answer is read page by page until the service says that's all", async () => {
  net = stubNet((url) => {
    if (url.host !== "hazards.fema.gov") return undefined;
    if (layerOf(url) === "3") return Response.json({ features: [] });
    const first = url.searchParams.get("resultOffset") === "0";
    const ring = first ? square(-95.09, 29.01, -95.08, 29.02) : square(-95.03, 29.07, -95.02, 29.08);
    return Response.json({ features: [{ attributes: { FLD_ZONE: first ? "VE" : "AO", SFHA_TF: "T" }, geometry: { rings: [ring] } }], exceededTransferLimit: first });
  });
  expect(await floodStatus([{ lat: 29.015, lng: -95.085 }, { lat: 29.075, lng: -95.025 }])).toEqual([{ kind: "high", zone: "VE" }, { kind: "high", zone: "AO" }]);
  expect(net.queries().filter((q) => q.outFields?.startsWith("FLD_ZONE")).map((q) => q.resultOffset)).toEqual(["0", "1000"]);
});

test("FEMA: an error from the service is an error, and isn't remembered as an answer", async () => {
  let broken = true;
  net = stubNet((url) => (url.host !== "hazards.fema.gov" ? undefined : Response.json(broken ? { error: { message: "Service busy" } } : { features: [] })));
  await expect(floodStatus([{ lat: 31.05, lng: -92.05 }])).rejects.toThrow("FEMA NFHL: Service busy");
  broken = false;
  expect(await floodStatus([{ lat: 31.05, lng: -92.05 }])).toEqual([{ kind: "unmapped" }]);
});

/** A stand-in for FEMA that drops the first `drops` connections, the way Bun reports a reset. */
function flakyFema(drops: number) {
  let asked = 0;
  net = stubNet((url) => {
    if (url.host !== "hazards.fema.gov") return undefined;
    if (asked++ < drops) throw Object.assign(new Error("The socket connection was closed unexpectedly"), { code: "ECONNRESET" });
    return Response.json({ features: [] });
  });
  return () => asked;
}

test("FEMA: a dropped connection is asked again a moment later, so one bad request doesn't cost the search its flood check", async () => {
  const waits = noWaiting();
  const asked = flakyFema(2);
  expect(await floodStatus([{ lat: 32.05, lng: -93.05 }])).toEqual([{ kind: "unmapped" }]);
  expect(asked()).toBe(4); // zones and panels, each dropped once and asked again
  expect(waits).toEqual([300, 300]);
});

test("FEMA: a connection that keeps dropping is an error after three tries each, not an endless wait", async () => {
  const waits = noWaiting();
  const asked = flakyFema(Infinity);
  await expect(floodStatus([{ lat: 33.05, lng: -94.05 }])).rejects.toThrow("socket connection was closed");
  expect(asked()).toBe(6);
  expect(waits.sort()).toEqual([300, 300, 600, 600]);
});

// --- Census roads ---------------------------------------------------------------------

test("Census roads: the nearest highway or major road within the distance asked, by name and kind", async () => {
  const eastWest = Array.from({ length: 41 }, (_, i) => [-96.09 + i * 0.002, 41.052] as [number, number]);
  net = stubNet((url) => {
    if (url.host !== "tigerweb.geo.census.gov") return undefined;
    return Response.json({
      features: layerOf(url) === "2"
        ? [{ attributes: { NAME: "I- 80" }, geometry: { paths: [eastWest] } }]
        : [{ attributes: { NAME: null }, geometry: { paths: [[[-96.049, 41.01], [-96.049, 41.09]]] } }, { attributes: { NAME: "No Shape Rd" } }],
    });
  });

  const [byTheMajorRoad, byTheHighway] = await nearestBusyRoad([{ lat: 41.05, lng: -96.05 }, { lat: 41.0515, lng: -96.07 }], 1600);
  expect(byTheMajorRoad).toMatchObject({ name: "", kind: "major road" });
  expect(byTheMajorRoad!.meters).toBeCloseTo(84, 0);
  expect(byTheHighway).toMatchObject({ name: "I- 80", kind: "highway" });
  expect(byTheHighway!.meters).toBeCloseTo(55.6, 0);
  // Nothing that close is "none", which is the quiet answer.
  expect(await nearestBusyRoad([{ lat: 41.05, lng: -96.05 }], 50)).toEqual([null]);

  // Primary roads (layer 2) and secondary roads (layer 6), once.
  expect(net.calls.map((c) => layerOf(c.url)).sort()).toEqual(["2", "6"]);
  expect(net.queries()[0]).toMatchObject({ where: "1=1", outFields: "NAME", returnGeometry: "true", outSR: "4326", resultOffset: "0", resultRecordCount: "2000", f: "json" });
});

test("Census roads: an error from the service is an error, not 'no roads here'", async () => {
  net = stubNet((url) => (url.host !== "tigerweb.geo.census.gov" ? undefined : Response.json({ error: { message: "Timeout" } })));
  await expect(nearestBusyRoad([{ lat: 42.05, lng: -97.05 }], 500)).rejects.toThrow("TIGERweb: Timeout");
});

// --- Routing --------------------------------------------------------------------------

const DEST = { lat: 40.5, lng: -105.08 };

test("routing: one table request per hundred homes, seconds read as minutes, and a route is never asked for twice", async () => {
  net = stubNet((url) => (url.host !== "router.project-osrm.org" ? undefined : Response.json({ code: "Ok", durations: [[600], [null], [905], [0]] })));
  const origins = [{ lat: 40.51, lng: -105.08 }, { lat: 40.52, lng: -105.08 }, { lat: 40.53, lng: -105.08 }];
  const landed: [number, number | null][] = [];

  expect(await travelMinutes(origins, DEST, "drive", (i, m) => landed.push([i, m]))).toEqual([10, null, 15.1]);
  expect(landed).toEqual([[0, 10], [1, null], [2, 15.1]]);
  // Homes first, the destination last, and only the column of times to it.
  expect(net.calls[0]!.url.pathname).toBe("/table/v1/driving/-105.08000,40.51000;-105.08000,40.52000;-105.08000,40.53000;-105.08000,40.50000");
  expect(net.queries()[0]).toEqual({ destinations: "3", annotations: "duration" });

  // "No route" is remembered too.
  expect(await travelMinutes(origins, DEST, "drive")).toEqual([10, null, 15.1]);
  expect(net.calls).toHaveLength(1);
});

test("routing: bike and walk times come from their own routers", async () => {
  net = stubNet((url) => (url.host !== "routing.openstreetmap.de" ? undefined : Response.json({ code: "Ok", durations: [[url.pathname.includes("routed-bike") ? 300 : 1200], [0]] })));
  const origin = [{ lat: 40.505, lng: -105.08 }];
  expect(await travelMinutes(origin, DEST, "bike")).toEqual([5]);
  expect(await travelMinutes(origin, DEST, "walk")).toEqual([20]);
  expect(net.calls.map((c) => c.url.pathname.split("/table")[0])).toEqual(["/routed-bike", "/routed-foot"]);
});

test("routing: a batch the router fails on is 'no answer' for those homes; if nothing came back at all, that's an error", async () => {
  spies = [spyOn(console, "error").mockImplementation(() => {})];
  const origins = Array.from({ length: 130 }, (_, i) => ({ lat: 40.6 + i * 0.0001, lng: -105.08 }));
  let n = 0;
  net = stubNet((url) => {
    if (url.host !== "router.project-osrm.org") return undefined;
    const homes = url.pathname.split(";").length - 1;
    return ++n === 1 ? Response.json({ code: "Ok", durations: [...Array.from({ length: homes }, () => [420]), [0]] }) : new Response("busy", { status: 503 });
  });
  const got = await travelMinutes(origins, DEST, "drive");
  expect(net.calls.map((c) => c.url.pathname.split(";").length - 1)).toEqual([100, 30]);
  expect(got.filter((m) => m === 7)).toHaveLength(100);
  expect(got.filter((m) => m === undefined)).toHaveLength(30);

  // A router that answers but can't build the table is a failure too.
  net.restore();
  net = stubNet((url) => (url.host !== "router.project-osrm.org" ? undefined : Response.json({ code: "InvalidQuery" })));
  await expect(travelMinutes([{ lat: 40.9, lng: -105.08 }], DEST, "drive")).rejects.toThrow("OSRM: InvalidQuery");
});

// --- Geocoding a destination ----------------------------------------------------------

const hit = (display_name: string, lat = "39.7527", lon = "-105.0001") => ({ lat, lon, display_name });
/** See skipWaits: the one-request-a-second gap is recorded, not sat through. */
function noWaiting() {
  const skipped = skipWaits();
  spies.push({ mockRestore: skipped.restore });
  return skipped.waits;
}

test("geocoding: a destination is looked up once near the search area, and its label is shortened to something sayable", async () => {
  noWaiting();
  net = stubNet((url) => (url.host !== "nominatim.openstreetmap.org" ? undefined
    : Response.json([hit("Union Station, 1701, Wynkoop Street, Lower Downtown, Denver, Colorado, 80202, United States")])));
  const near = { lat: 39.74, lng: -104.99 };

  const place = await geocode("  Union Station, Denver, CO ", near);
  expect(place).toEqual({ lat: 39.7527, lng: -105.0001, label: "Union Station, Wynkoop Street, Lower Downtown, Denver" });
  expect(net.calls[0]!.url.origin + net.calls[0]!.url.pathname).toBe("https://nominatim.openstreetmap.org/search");
  expect(net.queries()[0]).toEqual({
    q: "Union Station, Denver, CO", format: "jsonv2", limit: "1", countrycodes: "us", addressdetails: "0",
    viewbox: `${near.lng - 0.6},${near.lat + 0.6},${near.lng + 0.6},${near.lat - 0.6}`, // a nudge toward the area, not a limit
  });
  expect(new Headers(net.calls[0]!.init?.headers).get("User-Agent")).toStartWith("HomesCafe");

  // Asked again from anywhere in the same area: no request.
  expect(await geocode("union station, denver, co", { lat: 39.71, lng: -105.03 })).toEqual(place);
  expect(net.calls).toHaveLength(1);
});

test("geocoding: nothing near the search area means one more look nationally, a second apart", async () => {
  const waits = noWaiting();
  net = stubNet((url) => (url.host !== "nominatim.openstreetmap.org" ? undefined
    : Response.json(url.searchParams.has("viewbox") ? [] : [hit("Mayo Clinic, 200, 1st Street Southwest, Rochester, Minnesota, 55905, United States", "44.0225", "-92.4667")])));
  expect(await geocode("Mayo Clinic", { lat: 39.74, lng: -104.99 })).toEqual({ lat: 44.0225, lng: -92.4667, label: "Mayo Clinic, 1st Street Southwest, Rochester, Minnesota" });
  expect(net.queries().map((q) => "viewbox" in q)).toEqual([true, false]);
  expect(waits.at(-1)).toBeGreaterThan(1000); // the second request waited out the policy
  expect(waits.at(-1)).toBeLessThanOrEqual(1100);
});

test("geocoding: a place nobody maps is null, and that answer is remembered too", async () => {
  noWaiting();
  net = stubNet((url) => (url.host !== "nominatim.openstreetmap.org" ? undefined : Response.json([])));
  expect(await geocode("Xyzzy Plaza, Denver, CO")).toBeNull();
  expect(await geocode("Xyzzy Plaza, Denver, CO")).toBeNull();
  expect(net.calls).toHaveLength(1); // no area to widen from, so one request, once
});

// --- Places without the national extract ---------------------------------------------

test("places: without the local extract, a tile's places come from Overpass, trying the next server when one fails", async () => {
  const bodies: string[] = [];
  net = stubNet((url, init) => {
    if (!url.pathname.endsWith("/api/interpreter")) return undefined;
    if (url.host === "overpass-api.de") return new Response("rate limited", { status: 429 });
    bodies.push(String((init!.body as URLSearchParams).get("data")));
    return Response.json({
      elements: [
        { type: "node", lat: 33.051, lon: -112.05, tags: { name: "Saguaro Park" } },
        { type: "way", bounds: { minlat: 33.06, minlon: -112.06, maxlat: 33.062, maxlon: -112.058 }, tags: {} },
        { type: "relation", tags: { name: "No Position" } },
      ],
    });
  });

  const [byThePark, byTheUnnamedOne, nowhere] = await nearestPlaces([{ lat: 33.05, lng: -112.05 }, { lat: 33.0625, lng: -112.059 }, { lat: 33.09, lng: -112.09 }], "park", 800);
  expect(byThePark).toMatchObject({ name: "Saguaro Park" });
  expect(byThePark!.meters).toBeCloseTo(111.2, 0);
  expect(byTheUnnamedOne).toMatchObject({ name: "Unnamed park" });
  expect(nowhere).toBeNull();

  // One tile: the first server refused, the second answered, and the answer is kept.
  expect(net.calls.map((c) => c.url.host)).toEqual(["overpass-api.de", "maps.mail.ru"]);
  expect(bodies[0]).toStartWith("[out:json][timeout:90];(");
  expect(bodies[0]).toContain('["leisure"="park"]');
  expect(bodies[0]).toEndWith(");out tags bb qt;");
  await nearestPlaces([{ lat: 33.05, lng: -112.05 }], "park", 800);
  expect(net.calls).toHaveLength(2);
});

test("places: when every Overpass server fails, that's an error, not 'nothing nearby'", async () => {
  net = stubNet((url) => (url.pathname.endsWith("/api/interpreter") ? new Response("<html>busy</html>", { status: 200 }) : undefined));
  await expect(nearestPlaces([{ lat: 34.05, lng: -113.05 }], "grocery", 800)).rejects.toThrow("Overpass");
});
