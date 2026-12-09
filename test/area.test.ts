// The search area: a city, a ZIP, a point, or a place the user named (a neighborhood,
// a park), which is geocoded and searched by its outline.
import { afterEach, expect, spyOn, test } from "bun:test";
import { placeArea, resolveArea, UserError, type SearchArea } from "../src/area.ts";
import { cachePut, DAY } from "../src/cache.ts";
import { geocodeArea, toNamedArea, type NamedArea } from "../src/data/geocode.ts";
import { haversine, M_PER_MILE } from "../src/geo.ts";
import { skipWaits } from "./net-stub.ts";

// Around Denver: 0.01° of latitude ≈ 0.69 mi, 0.01° of longitude ≈ 0.53 mi.
const LAT = 39.73, LNG = -104.98;
const r5 = (n: number) => Number(n.toFixed(5));
const square = (half: number, lat = LAT, lng = LNG): [number, number][] =>
  ([[lng - half, lat - half], [lng + half, lat - half], [lng + half, lat + half], [lng - half, lat + half], [lng - half, lat - half]] as [number, number][])
    .map(([x, y]) => [r5(x), r5(y)]);
const north = (miles: number) => ({ lat: LAT + miles / 69.09, lng: LNG });

const hit = (over: object) => ({ lat: String(LAT), lon: String(LNG), display_name: "Somewhere, Denver, Colorado, United States", ...over });
const DENVER = { city: "Denver", county: "Denver", state: "Colorado", "ISO3166-2-lvl4": "US-CO" };

const HITS: [string, object, Partial<NamedArea>][] = [
  ["a neighborhood mapped as an area has an outline, and homes are in it",
    hit({ name: "Capitol Hill", category: "place", addresstype: "suburb", address: { suburb: "Capitol Hill", ...DENVER }, geojson: { type: "Polygon", coordinates: [square(0.005)] } }),
    { name: "Capitol Hill", label: "Capitol Hill, Denver, CO", kind: "neighborhood", rings: [square(0.005)] }],
  ["a neighborhood mapped as a point has no outline",
    hit({ name: "Wicker Park", category: "place", addresstype: "quarter", address: { quarter: "Wicker Park", city: "Chicago", county: "Cook County", "ISO3166-2-lvl4": "US-IL" }, geojson: { type: "Point", coordinates: [LNG, LAT] } }),
    { label: "Wicker Park, Chicago, IL", kind: "neighborhood", rings: undefined }],
  ["a New York neighborhood is labeled by its borough",
    hit({ name: "Park Slope", category: "place", addresstype: "neighbourhood", address: { borough: "Brooklyn", city: "New York", "ISO3166-2-lvl4": "US-NY" } }),
    { label: "Park Slope, Brooklyn, NY", kind: "neighborhood" }],
  ["a park is a feature: homes are near it, not in it",
    hit({ name: "Washington Park", category: "leisure", addresstype: "park", address: { park: "Washington Park", ...DENVER }, geojson: { type: "Polygon", coordinates: [square(0.004)] } }),
    { label: "Washington Park, Denver, CO", kind: "feature" }],
  ["a campus in several pieces keeps every piece",
    hit({ name: "University of Denver", category: "amenity", addresstype: "amenity", address: DENVER, geojson: { type: "MultiPolygon", coordinates: [[square(0.002)], [square(0.001, LAT + 0.01)]] } }),
    { kind: "feature", rings: [square(0.002), square(0.001, LAT + 0.01)] }],
  ["a city is a city, labeled with its state",
    hit({ name: "Denver", category: "boundary", addresstype: "city", address: DENVER }),
    { name: "Denver", label: "Denver, CO", state: "CO", kind: "city" }],
  ["a county is somewhere people live, like a neighborhood",
    hit({ name: "Boulder County", category: "boundary", addresstype: "county", address: { county: "Boulder County", "ISO3166-2-lvl4": "US-CO" } }),
    { label: "Boulder County, CO", kind: "neighborhood" }],
  ["a result with no name of its own is named from its address line",
    hit({ display_name: "Five Points, Denver, Colorado, United States", category: "place", address: DENVER }),
    { name: "Five Points", label: "Five Points, Denver, CO" }],
];
for (const [name, raw, want] of HITS) {
  test(`geocoder result: ${name}`, () => {
    const got = toNamedArea(raw as Parameters<typeof toNamedArea>[0]);
    expect(got).toMatchObject(Object.fromEntries(Object.entries(want).filter(([, v]) => v !== undefined)));
    for (const [k, v] of Object.entries(want)) if (v === undefined) expect(got).not.toHaveProperty(k);
    expect(got.center).toEqual({ lat: LAT, lng: LNG });
  });
}

test("a very detailed outline is thinned so it stays cheap to test homes against and to send to the map", () => {
  // A 0.3° circle drawn with 4,000 points.
  const circle = Array.from({ length: 4001 }, (_, i): [number, number] => [LNG + 0.3 * Math.cos((i / 4000) * 2 * Math.PI), LAT + 0.3 * Math.sin((i / 4000) * 2 * Math.PI)]);
  const { rings } = toNamedArea(hit({ name: "Big", category: "boundary", geojson: { type: "Polygon", coordinates: [circle] } }) as Parameters<typeof toNamedArea>[0]);
  expect(rings![0]!.length).toBeLessThanOrEqual(600);
  expect(rings![0]!.length).toBeGreaterThan(50);
  expect(rings![0]![0]).toEqual(rings![0]!.at(-1)!); // still closed
});

const CAP_HILL: NamedArea = { name: "Capitol Hill", label: "Capitol Hill, Denver, CO", state: "CO", kind: "neighborhood", center: { lat: LAT, lng: LNG }, rings: [square(0.005)] };
const PARK: NamedArea = { name: "Washington Park", label: "Washington Park, Denver, CO", state: "CO", kind: "feature", center: { lat: LAT, lng: LNG }, rings: [square(0.005)] };
const LODO: NamedArea = { name: "Lower Downtown", label: "Lower Downtown, Denver, CO", state: "CO", kind: "neighborhood", center: { lat: LAT, lng: LNG } };
const radius = (a: SearchArea) => a.fetch as Extract<SearchArea["fetch"], { kind: "radius" }>;

test("a neighborhood with a mapped boundary is searched by that boundary", () => {
  const a = placeArea(CAP_HILL);
  expect(a.label).toBe("in Capitol Hill, Denver, CO");
  expect(a.note).toBe("Homes inside the boundary OpenStreetMap maps for Capitol Hill.");
  expect(a.shape).toEqual({ rings: CAP_HILL.rings });
  expect(a.keep!({ lat: LAT + 0.004, lng: LNG })).toBe(true);
  expect(a.keep!({ lat: LAT + 0.006, lng: LNG })).toBe(false);
  // The circle asked of the listings provider reaches every corner of the boundary, and not much more.
  const f = radius(a);
  const corner = haversine({ lat: f.latitude, lng: f.longitude }, { lat: LAT + 0.005, lng: LNG + 0.005 }) / M_PER_MILE;
  expect(f.radiusMiles).toBeGreaterThanOrEqual(corner);
  expect(f.radiusMiles).toBeLessThan(corner + 0.1);
});

test("a distance from a neighborhood is measured from its boundary, so the whole neighborhood still counts", () => {
  const a = placeArea(CAP_HILL, 0.5);
  expect(a.label).toBe("within 0.5 mi of Capitol Hill, Denver, CO");
  expect(a.keep!({ lat: LAT, lng: LNG })).toBe(true);
  expect(a.keep!(north(0.345 + 0.45))).toBe(true); // the boundary is 0.345 mi north of the center
  expect(a.keep!(north(0.345 + 0.55))).toBe(false);
  expect(radius(a).radiusMiles).toBeGreaterThanOrEqual(0.9);
});

test("homes are near a park, not in it: a mile from its edge unless the user gave a distance", () => {
  const a = placeArea(PARK);
  expect(a.label).toBe("within 1 mi of Washington Park, Denver, CO");
  expect(a.note).toBe("Measured in a straight line from the mapped outline of Washington Park (OpenStreetMap).");
  expect(a.shape).toEqual({ rings: PARK.rings, withinMiles: 1 }); // the map draws the park and says the search reaches a mile past it
  // More than a mile from the park's center, but under a mile from its edge.
  expect(a.keep!(north(1.3))).toBe(true);
  expect(a.keep!(north(1.4))).toBe(false);
  expect(placeArea(PARK, 0.25).keep!(north(0.7))).toBe(false);
});

test("a neighborhood with no mapped boundary is a circle around its center, and the result says so", () => {
  const a = placeArea(LODO);
  expect(a.fetch).toEqual({ kind: "radius", latitude: LAT, longitude: LNG, radiusMiles: 1 });
  expect(a.label).toBe("within 1 mi of Lower Downtown, Denver, CO");
  expect(a.note).toBe("OpenStreetMap has no boundary for Lower Downtown, so this is a 1 mi circle around its center, not the neighborhood's exact edges.");
  expect(a.shape).toEqual({ circle: { lat: LAT, lng: LNG, radiusMiles: 1 } });
  expect(a.keep).toBeUndefined(); // the provider's own radius search is the area

  // The user's own distance needs no explaining.
  const asked = placeArea(LODO, 2);
  expect(asked.label).toBe("within 2 mi of Lower Downtown, Denver, CO");
  expect(asked.note).toBeUndefined();
});

test("a city given as a place is searched as the city, unless a distance came with it", () => {
  const denver: NamedArea = { name: "Denver", label: "Denver, CO", state: "CO", kind: "city", center: { lat: LAT, lng: LNG }, rings: [square(0.2)] };
  expect(placeArea(denver)).toEqual({ fetch: { kind: "city", city: "Denver", state: "CO" }, label: "in Denver, CO" });
  expect(placeArea({ ...denver, rings: undefined }, 3).label).toBe("within 3 mi of Denver, CO");
});

test("a place too big for one search is turned down with what to give instead", () => {
  const colorado: NamedArea = { name: "Colorado", label: "Colorado, CO", kind: "neighborhood", center: { lat: 39, lng: -105.5 }, rings: [square(2, 39, -105.5)] };
  expect(() => placeArea(colorado)).toThrow(new UserError('"Colorado, CO" is too big to search as one place. Give a city and state, a ZIP code, or a neighborhood.'));
});

// --- resolveArea: what the tool is given -> the area ---------------------

const seed = (query: string, value: NamedArea | null) => cachePut("geocode-area", query, value, DAY);
let fetchWas: typeof fetch | undefined;
let waiting: ReturnType<typeof skipWaits> | undefined;
afterEach(() => { if (fetchWas) globalThis.fetch = fetchWas; fetchWas = undefined; waiting?.restore(); waiting = undefined; });

const PLAIN: [string, object, SearchArea][] = [
  ["a city", { city: " denver ", state: "co" }, { fetch: { kind: "city", city: "denver", state: "CO" }, label: "in denver, CO" }],
  ["a ZIP", { zipCode: "80202" }, { fetch: { kind: "zip", zipCode: "80202" }, label: "in ZIP 80202" }],
  ["a point with a radius", { latitude: 39.7392, longitude: -104.9903, radiusMiles: 2 },
    { fetch: { kind: "radius", latitude: 39.7392, longitude: -104.9903, radiusMiles: 2 }, label: "within 2 mi of 39.739, -104.990", shape: { circle: { lat: 39.7392, lng: -104.9903, radiusMiles: 2 } } }],
  ["a point alone gets 5 miles", { latitude: 39.7392, longitude: -104.9903 },
    { fetch: { kind: "radius", latitude: 39.7392, longitude: -104.9903, radiusMiles: 5 }, label: "within 5 mi of 39.739, -104.990", shape: { circle: { lat: 39.7392, lng: -104.9903, radiusMiles: 5 } } }],
  ["a ZIP wins over the city it's in", { zipCode: "80202", city: "Denver", state: "CO" }, { fetch: { kind: "zip", zipCode: "80202" }, label: "in ZIP 80202" }],
];
for (const [name, input, want] of PLAIN) {
  test(`area from ${name}`, async () => expect(await resolveArea(input)).toEqual(want));
}

test("no area at all asks for one", () => {
  expect(resolveArea({})).rejects.toThrow("Give an area: city and state, a ZIP code, a neighborhood or named place, a school district and state, or a point with a radius.");
  expect(resolveArea({ city: "Denver" })).rejects.toBeInstanceOf(UserError);
});

test("a named place wins over the city and ZIP given with it, and borrows the city and state it didn't mention", async () => {
  seed("capitol hill, denver, co", CAP_HILL);
  expect((await resolveArea({ place: "Capitol Hill", city: "Denver", state: "co", zipCode: "80203" })).label).toBe("in Capitol Hill, Denver, CO");
  expect((await resolveArea({ place: "Capitol Hill, Denver, CO", city: "Denver", state: "CO" })).label).toBe("in Capitol Hill, Denver, CO");
  expect((await resolveArea({ place: "  Capitol Hill,  Denver, CO ", radiusMiles: 0.5 })).label).toBe("within 0.5 mi of Capitol Hill, Denver, CO");
});

test("a place the map doesn't know is an error that says what to try, not a search of somewhere else", () => {
  seed("capitl hil, denver, co", null);
  expect(resolveArea({ place: "Capitl Hil, Denver, CO" })).rejects.toThrow(new UserError('Couldn\'t find "Capitl Hil, Denver, CO" on the map. Check the name and include its city and state, or use a ZIP code.'));
});

test("when the geocoder is down, the search says so and offers a ZIP or city instead", async () => {
  const quiet = spyOn(console, "error").mockImplementation(() => {});
  waiting = skipWaits();
  await expect(resolveArea({ place: "Baker, Denver, CO" })).rejects.toThrow(new UserError('Couldn\'t look up "Baker, Denver, CO" on the map right now. Try again in a minute, or use a ZIP code or city and state.'));
  quiet.mockRestore();
});

test("a named place costs one polite geocoder request, then none", async () => {
  waiting = skipWaits(); // the one-request-a-second gap after the test above is skipped, not sat through
  const asked: { url: URL; agent: string | null }[] = [];
  fetchWas = globalThis.fetch;
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    asked.push({ url: new URL(String(input)), agent: new Headers(init?.headers).get("User-Agent") });
    return Response.json([hit({ name: "Congress Park", category: "place", addresstype: "neighbourhood", address: DENVER, geojson: { type: "Polygon", coordinates: [square(0.005)] } })]);
  }) as unknown as typeof fetch;

  const first = await geocodeArea("Congress Park,  Denver, CO");
  expect(first).toMatchObject({ label: "Congress Park, Denver, CO", kind: "neighborhood", rings: [square(0.005)] });
  expect(await geocodeArea("congress park, denver, co")).toEqual(first!);

  expect(asked).toHaveLength(1);
  expect(asked[0]!.url.origin + asked[0]!.url.pathname).toBe("https://nominatim.openstreetmap.org/search");
  expect(Object.fromEntries(asked[0]!.url.searchParams)).toEqual({
    q: "Congress Park, Denver, CO", format: "jsonv2", limit: "1", countrycodes: "us", addressdetails: "1", polygon_geojson: "1", polygon_threshold: "0.0001",
  });
  expect(asked[0]!.agent).toStartWith("HomesCafe"); // Nominatim's usage policy: identify the app
});
