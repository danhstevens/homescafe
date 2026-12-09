// The server as ChatGPT reaches it: a real MCP client and the real server, joined in memory.
// Only RentCast is stubbed; every other outside source is unreachable, as in all tests.
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Comparison } from "../src/compare.ts";
import { cachePut, DAY } from "../src/cache.ts";
import { config } from "../src/config.ts";
import type { District } from "../src/data/districts.ts";
import type { NamedArea } from "../src/data/geocode.ts";
import type { HomeDetails } from "../src/details.ts";
import { createServer, WIDGET_URI } from "../src/mcp.ts";
import { bboxOf, tilesFor } from "../src/geo.ts";
import type { SearchResult } from "../src/search.ts";
import { page, stubRentcast } from "./rentcast-stub.ts";

const idOf = (n: number) => `${n}-Elm-St,-Denver,-CO-80202`;
const listing = (n: number, bedrooms: number, price: number) => ({
  id: idOf(n), formattedAddress: `${n} Elm St, Denver, CO 80202`, addressLine1: `${n} Elm St`, city: "Denver", state: "CO", zipCode: "80202",
  latitude: 39.75 + n / 100_000, longitude: -104.99, propertyType: "Single Family", bedrooms, bathrooms: 2, squareFootage: 1_800, yearBuilt: 1990,
  daysOnMarket: 12, status: "Active", price,
});
/** Six active listings in ZIP 80202. Against "3+ beds, under $750K": three fit, two miss one must-have, one misses both. */
const LISTED = [listing(101, 3, 600_000), listing(202, 4, 700_000), listing(303, 3, 780_000), listing(404, 2, 500_000), listing(505, 3, 650_000), listing(606, 1, 900_000)];
/** Public records: 101 has a garage, 202 has none, and nobody else has a record at all. */
const RECORDS: Record<string, object> = {
  [idOf(101)]: { id: idOf(101), features: { garage: true, garageSpaces: 2 }, owner: { names: ["Jane Doe"], mailingAddress: { formattedAddress: "PO Box 1" } } },
  [idOf(202)]: { id: idOf(202), features: { garage: false } },
};

/**
 * A neighborhood the geocoder knows by its boundary: a square 0.01° on a side. Three homes are
 * listed in the circle that covers it, and one of them (909) is just outside the boundary.
 */
const HILL = { lat: 39.73, lng: -104.98 };
const ELM_HILL: NamedArea = {
  name: "Elm Hill", label: "Elm Hill, Denver, CO", state: "CO", kind: "neighborhood", center: HILL,
  rings: [[[-104.985, 39.725], [-104.975, 39.725], [-104.975, 39.735], [-104.985, 39.735], [-104.985, 39.725]]],
};
const onTheHill = (n: number, dLat: number) => ({ ...listing(n, 3, 500_000 + n * 100), latitude: HILL.lat + dLat, longitude: HILL.lng });
const AROUND_HILL = [onTheHill(707, 0.001), onTheHill(808, -0.004), onTheHill(909, 0.0065)];
/** Homes on record around it that aren't listed: one inside the boundary, one outside. */
const RECORDED_AROUND_HILL = [onTheHill(111, 0.002), onTheHill(222, -0.0065)].map(({ price: _price, status: _status, ...r }) => r);

/** School districts as the Census would map them: one over the north of Elm Hill, two splitting the ZIP's listings. */
const rect = (minLat: number, maxLat: number, minLng = -105, maxLng = -104.97): [number, number][] =>
  [[minLng, minLat], [maxLng, minLat], [maxLng, maxLat], [minLng, maxLat], [minLng, minLat]];
const DISTRICTS: [District, [number, number][]][] = [
  [{ geoid: "0899001", name: "Elm Valley School District 7", level: "unified", grades: "PK-12" }, rect(39.728, 39.74, -104.985, -104.975)],
  [{ geoid: "0899002", name: "Elm Heights Public Schools", level: "unified", grades: "PK-12" }, rect(39.7535, 39.76)],
  [{ geoid: "0899003", name: "Lowland School District 2", level: "unified", grades: "K-12" }, rect(39.745, 39.7535)],
];
function mapDistricts() {
  cachePut("districts-state", "08", DISTRICTS.map(([d]) => d), DAY);
  for (const [d, ring] of DISTRICTS) cachePut("district-shape", `unified:${d.geoid}`, { rings: [ring], bbox: bboxOf(ring.map(([lng, lat]) => ({ lat, lng })))! }, DAY);
  for (const t of tilesFor({ minLat: 39.72, maxLat: 39.76, minLng: -105, maxLng: -104.97 }, 0.2)) cachePut("districts", t.key, DISTRICTS.map(([d]) => d), DAY);
}

const SEARCH = {
  area: { zipCode: "80202" },
  criteria: [
    { label: "3+ beds", tier: "listed", mode: "filter", check: { kind: "field", field: "bedrooms", op: ">=", value: 3 } },
    { label: "Under $750K", tier: "listed", mode: "filter", check: { kind: "field", field: "price", op: "<=", value: 750_000 } },
    { label: "Garage", tier: "listed", mode: "preference", weight: 3, check: { kind: "record", feature: "garage" } },
    { label: "Near a park", tier: "computed", mode: "preference", check: { kind: "near", place: "park", withinMiles: 1 } },
    { label: "Good light", tier: "judged", mode: "preference", check: { kind: "other" } },
    { label: "Mostly white neighborhood", tier: "judged", mode: "filter", check: { kind: "other" } },
  ],
};

let client: Client;
let rentcast: ReturnType<typeof stubRentcast>;
let down: number | undefined; // when set, RentCast answers every request with this status
let quiet: { mockRestore(): void };
let found: Awaited<ReturnType<typeof call<SearchResult>>>;
let firstSearchRequests: string[];

async function call<T>(name: string, args: object) {
  const r = await client.callTool({ name, arguments: args as Record<string, unknown> });
  return { text: (r.content as { text: string }[])[0]!.text, data: r.structuredContent as T, isError: r.isError === true };
}

beforeAll(async () => {
  quiet = spyOn(console, "error").mockImplementation(() => {}); // failed lookups are logged; the tests read them from the results
  rentcast = stubRentcast((url) => {
    if (down) return new Response("unavailable", { status: down });
    if (url.pathname === "/v1/properties") return page(RECORDED_AROUND_HILL, RECORDED_AROUND_HILL.length);
    if (url.searchParams.has("radius")) return page(AROUND_HILL, AROUND_HILL.length);
    if (url.pathname === "/v1/listings/sale") return page(LISTED, LISTED.length);
    const record = RECORDS[decodeURIComponent(url.pathname.split("/").pop()!)];
    return record ? Response.json(record) : new Response("{}", { status: 404 });
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "homescafe-tests", version: "0" });
  await Promise.all([createServer().connect(serverSide), client.connect(clientSide)]);
  found = await call<SearchResult>("search_homes", SEARCH);
  firstSearchRequests = rentcast.paths();
});

afterAll(async () => {
  await client.close();
  rentcast.restore();
  quiet.mockRestore();
});

test("the instructions open with the ledger rule and fair housing, where a host is sure to read them", () => {
  const opening = client.getInstructions()!.slice(0, 512);
  expect(opening).toContain("one entry per thing they asked for; never drop one");
  expect(opening).toContain("Fair housing: never pass criteria about who lives somewhere");
});

test("three read-only tools; search and compare render in the widget, details is text", async () => {
  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name)).toEqual(["search_homes", "get_home_details", "compare_homes"]);
  for (const t of tools) expect(t.annotations, t.name).toMatchObject({ readOnlyHint: true, destructiveHint: false });
  const template = (name: string) => tools.find((t) => t.name === name)!._meta?.["openai/outputTemplate"];
  expect(template("search_homes")).toBe(WIDGET_URI);
  expect(template("compare_homes")).toBe(WIDGET_URI);
  expect(template("get_home_details")).toBeUndefined();
  // Only the area is required; a search with no criteria yet is still a search.
  expect(tools[0]!.inputSchema).toMatchObject({ required: ["area"], properties: { criteria: {}, intent: {}, market: {}, sort: {}, sortCriterion: {} } });
});

test("the widget is one self-contained document that may load images only from this server", async () => {
  const { resources } = await client.listResources();
  expect(resources.map((r) => r.uri)).toEqual([WIDGET_URI]);
  const doc = (await client.readResource({ uri: WIDGET_URI })).contents[0] as unknown as { text: string; mimeType: string; _meta: { ui: { csp: unknown } } };
  expect(doc.mimeType).toBe("text/html;profile=mcp-app");
  expect(doc.text).toStartWith("<!doctype html>");
  expect(doc.text).toContain('<div id="root"></div>');
  expect(doc.text).not.toMatch(/<script[^>]+\bsrc=|<link\b/i);
  expect(doc._meta.ui.csp).toEqual({ connectDomains: [], resourceDomains: [config.publicUrl] });
});

test("a search checks every listing and answers in text for the model and data for the widget", () => {
  expect(found.isError).toBe(false);
  expect(found.data.totals).toMatchObject({ inArea: 6, matches: 3, confirmed: 3, nearMisses: 2 });
  // Ranked by fit: the garage is the only nice-to-have that could be checked.
  expect(found.data.results.map((h) => h.id)).toEqual([idOf(101), idOf(505), idOf(202)]);
  expect(found.data.nearMisses.map((h) => [h.id, h.nearMiss?.gap])).toEqual([[idOf(303), "$30K over budget"], [idOf(404), "1 bed short"]]);
  expect(found.data.relaxations.map((x) => [x.label, x.adds])).toEqual([["2+ beds instead of 3+", 1], ["Raise budget to $825K", 1]]);

  expect(found.text).toStartWith("3 of 6 active for-sale listings in ZIP 80202 are CONFIRMED on every must-have");
  expect(found.text).toContain(`1. 101 Elm St, Denver (id ${idOf(101)}): $600,000, 3bd, 2ba, 1,800 sqft, built 1990`);
  expect(found.text).toContain('misses "Under $750K": $30K over budget');
  expect(found.text).toContain("- Raise budget to $825K: +1 homes");
});

test("one listings request, looser than the must-haves, and a record lookup only for homes shown", () => {
  expect(firstSearchRequests[0]).toBe("/listings/sale?status=Active&limit=500&zipCode=80202&price=*:900000&bedrooms=2:*&includeTotalCount=true&offset=0");
  // Matches first, then near misses. 606 misses two must-haves, is never shown, and costs nothing.
  expect(firstSearchRequests.slice(1)).toEqual([101, 202, 505, 303, 404].map((n) => `/properties/${idOf(n)}`));
});

test("what couldn't be checked is unknown with the reason, never a pass", () => {
  const receipt = (n: number, criterionId: string) => found.data.results.find((h) => h.id === idOf(n))!.receipts.find((r) => r.criterionId === criterionId)!;
  expect(receipt(101, "garage")).toMatchObject({ status: "met", evidence: "2-car garage (property record)" });
  expect(receipt(202, "garage")).toMatchObject({ status: "missed", evidence: "No garage (property record)" });
  expect(receipt(505, "garage")).toMatchObject({ status: "unknown", evidence: "No public property record found" });
  // OpenStreetMap is unreachable in tests: the check stays in the ledger with the reason, on every home.
  for (const h of found.data.results) expect(h.receipts.find((r) => r.criterionId === "near-a-park")).toMatchObject({ status: "unknown", evidence: "Couldn't reach OpenStreetMap places right now" });
  expect(found.data.ledger.find((c) => c.id === "near-a-park")!.note).toBe("Couldn't reach OpenStreetMap places right now");
  expect(found.text).toContain("Near a park: unknown (Couldn't reach OpenStreetMap places right now)");
});

test("every criterion comes back in the ledger, including the one that can't be checked and the one that's declined", () => {
  expect(found.data.ledger.map((c) => c.label)).toEqual(SEARCH.criteria.map((c) => c.label));
  expect(found.data.ledger.find((c) => c.label === "Good light")).toMatchObject({ tier: "judged", note: expect.stringContaining("Can't verify from data") });
  // Sent as a must-have; declined, kept visible, and applied to nothing: three homes still match.
  expect(found.data.ledger.find((c) => c.label === "Mostly white neighborhood")).toMatchObject({ declined: true, mode: "preference", note: expect.stringContaining("Fair housing") });
  expect(found.text).toContain('- DECLINED "Mostly white neighborhood": Fair housing');
});

test("nothing returned names an owner or exposes a photo provider's key", async () => {
  const details = await call<HomeDetails>("get_home_details", { id: idOf(101) });
  const everything = JSON.stringify([found, details]);
  expect(everything).not.toContain("Jane");
  expect(everything).not.toContain("PO Box");
  // Photos are links to this server's signed proxy.
  expect(everything).not.toContain("googleapis.com");
  for (const url of Object.values(found.data.results[0]!.photos ?? {})) expect(url).toStartWith(`${config.publicUrl}/img/`);
});

test("follow-ups about homes from the search cost no requests", async () => {
  const before = rentcast.calls.length;
  const details = await call<HomeDetails>("get_home_details", { id: idOf(101) });
  expect(details.isError).toBe(false);
  expect(details.data).toMatchObject({ view: "details", address: "101 Elm St, Denver, CO 80202", status: "For sale", price: 600_000, features: ["Garage, 2 spaces"] });
  expect(details.text).toContain("Only state what's listed here; anything not listed is unknown.");

  const compared = await call<Comparison>("compare_homes", { ids: [idOf(101), idOf(202)] });
  expect(compared.isError).toBe(false);
  expect(compared.data.view).toBe("compare");
  // The receipts from the search carry over, so both views show the same evidence.
  expect(compared.text).toContain("- Garage (nice): A [met] 2-car garage (property record) | B [missed] No garage (property record)");
  expect(compared.text).toContain("- Price: A $600K | B $700K");
  expect(compared.text).not.toContain("Mostly white");

  const sorted = await call<SearchResult>("search_homes", { ...SEARCH, sort: "price_high" });
  expect(sorted.data.results.map((h) => h.price)).toEqual([700_000, 650_000, 600_000]);
  expect(sorted.text).toContain("sorted by price, highest first");

  expect(rentcast.calls.length).toBe(before);
});

test("a criterion about how the record describes the home is checked in the record's own words", async () => {
  const before = rentcast.calls.length;
  const attached = { label: "Attached garage", tier: "listed", mode: "preference", check: { kind: "record", feature: "garageType", is: ["Attached", "Built-in"] } };
  const r = await call<SearchResult>("search_homes", { ...SEARCH, criteria: [...SEARCH.criteria.slice(0, 2), attached] });
  const evidence = (n: number) => { const x = r.data.results.find((h) => h.id === idOf(n))!.receipts.find((y) => y.criterionId === "attached-garage")!; return [x.status, x.evidence]; };
  expect(evidence(101)).toEqual(["unknown", "Garage on the property record, type not stated"]);
  expect(evidence(202)).toEqual(["missed", "No garage on the property record"]);
  expect(evidence(505)).toEqual(["unknown", "No public property record found"]);
  expect(rentcast.calls.length).toBe(before);

  const vague = await call("search_homes", { ...SEARCH, criteria: [{ label: "Nice view", tier: "listed", check: { kind: "record", feature: "view" } }] });
  expect(vague.isError).toBe(true);
  expect(vague.text).toContain('record feature "view" needs "is"');
});

test("comparing a home nobody searched for says so instead of guessing", async () => {
  const r = await call<Comparison>("compare_homes", { ids: [idOf(101), "999-Nowhere-Rd,-Denver,-CO-80202"] });
  expect(r.isError).toBe(true);
  expect(r.data.error).toContain("999-Nowhere-Rd,-Denver,-CO-80202");
});

test("arguments that don't fit the schema are rejected before anything is fetched", async () => {
  const before = rentcast.calls.length;
  const r = await call("search_homes", { area: { zipCode: "80203" }, criteria: [{ label: "Cozy", check: { kind: "vibes" } }] });
  expect(r.isError).toBe(true);
  expect(r.text).toContain("Invalid arguments for tool search_homes");
  expect(r.text).toContain("criteria[0].check.kind");
  expect(rentcast.calls.length).toBe(before);
});

test("a search with no area asks for one", async () => {
  const r = await call<SearchResult>("search_homes", { area: {}, criteria: [] });
  expect(r.isError).toBe(true);
  expect(r.text).toBe("Give an area: city and state, a ZIP code, a neighborhood or named place, a school district and state, or a point with a radius.");
  expect(r.data).toMatchObject({ view: "results", results: [], error: r.text });
});

test("a search of a neighborhood returns the homes inside its boundary, not everything in the circle fetched around it", async () => {
  cachePut("geocode-area", "elm hill, denver, co", ELM_HILL, DAY);
  const before = rentcast.calls.length;
  const r = await call<SearchResult>("search_homes", { area: { place: "Elm Hill, Denver, CO" }, market: "all", criteria: [] });
  expect(r.isError).toBe(false);

  // One circle that covers the boundary (its corners are 0.44 mi from the middle), for listings and for records.
  expect(rentcast.paths().slice(before)).toEqual([
    "/listings/sale?status=Active&limit=500&latitude=39.73&longitude=-104.98&radius=0.5&includeTotalCount=true&offset=0",
    "/properties?limit=500&latitude=39.73&longitude=-104.98&radius=0.5&includeTotalCount=true&offset=0",
  ]);
  expect(r.data.results.map((h) => h.id).sort()).toEqual([idOf(707), idOf(808)]);
  expect(r.data.offMarket.map((h) => h.id)).toEqual([idOf(111)]);
  expect(r.data.totals).toMatchObject({ inArea: 2, matches: 2, offMarket: { inArea: 1, matches: 1 } });

  // The user and the model are both told where that was, and the map gets the outline to draw.
  expect(r.data.areaLabel).toBe("in Elm Hill, Denver, CO");
  expect(r.data.area).toEqual({ rings: ELM_HILL.rings, note: "Homes inside the boundary OpenStreetMap maps for Elm Hill." });
  expect(r.text).toStartWith("2 of 2 active for-sale listings in Elm Hill, Denver, CO are CONFIRMED on every must-have");
  expect(r.text).toContain("Search area: Homes inside the boundary OpenStreetMap maps for Elm Hill.");
  // The widget re-runs the search from the echoed query, so the place has to be in it as given.
  expect(r.data.query.area).toEqual({ place: "Elm Hill, Denver, CO" });
});

test("a neighborhood the map doesn't know is an error the model can act on, and costs nothing", async () => {
  cachePut("geocode-area", "elm hil, denver, co", null, DAY);
  const before = rentcast.calls.length;
  const r = await call<SearchResult>("search_homes", { area: { place: "Elm Hil, Denver, CO" }, criteria: [] });
  expect(r.isError).toBe(true);
  expect(r.text).toBe('Couldn\'t find "Elm Hil, Denver, CO" on the map. Check the name and include its city and state, or use a ZIP code.');
  expect(rentcast.calls.length).toBe(before);
});

test("a search of a school district returns the homes inside its Census boundary", async () => {
  mapDistricts();
  const before = rentcast.calls.length;
  const r = await call<SearchResult>("search_homes", { area: { schoolDistrict: "Elm Valley", state: "CO" }, criteria: [] });
  expect(r.isError).toBe(false);

  // One circle that covers the boundary; the home south of the district line is fetched and left out.
  expect(rentcast.paths().slice(before)).toEqual(["/listings/sale?status=Active&limit=500&latitude=39.734&longitude=-104.98&radius=0.5&includeTotalCount=true&offset=0"]);
  expect(r.data.results.map((h) => h.id).sort()).toEqual([idOf(707), idOf(909)]);
  expect(r.data.areaLabel).toBe("in Elm Valley School District 7, CO");
  const note = "Homes inside the Census Bureau's boundary for Elm Valley School District 7 (grades PK-12). That is the district serving the address, not a particular school's attendance zone.";
  expect(r.data.area).toEqual({ rings: [DISTRICTS[0]![1]], note });
  expect(r.text).toStartWith("2 of 2 active for-sale listings in Elm Valley School District 7, CO are CONFIRMED on every must-have");
  expect(r.text).toContain(`Search area: ${note}`);
  expect(r.data.query.area).toEqual({ schoolDistrict: "Elm Valley", state: "CO" });
});

test("a district two districts share a name with is a question, and costs nothing", async () => {
  mapDistricts();
  const before = rentcast.calls.length;
  const r = await call<SearchResult>("search_homes", { area: { schoolDistrict: "Elm", state: "CO" }, criteria: [] });
  expect(r.isError).toBe(true);
  expect(r.text).toStartWith('"Elm" matches 2 school districts in CO: Elm Valley School District 7; Elm Heights Public Schools. Ask which one');
  expect(rentcast.calls.length).toBe(before);
});

test("a must-have school district is checked home by home, and details and comparisons name each home's district", async () => {
  mapDistricts();
  const r = await call<SearchResult>("search_homes", {
    area: { zipCode: "80202" },
    criteria: [{ label: "In the Elm Heights school district", tier: "computed", mode: "filter", check: { kind: "schoolDistrict", name: "Elm Heights" } }],
  });
  expect(r.isError).toBe(false);
  expect(r.data.results.map((h) => h.id).sort()).toEqual([idOf(404), idOf(505), idOf(606)]);
  expect(r.data.nearMisses.map((h) => h.id).sort()).toEqual([idOf(101), idOf(202), idOf(303)]);
  expect(r.data.ledger[0]).toMatchObject({
    tier: "computed", mode: "filter",
    method: "Census Bureau school district boundaries, counting Elm Heights Public Schools; a district, not a school's attendance zone or a rating",
  });
  expect(r.data.results[0]!.receipts[0]).toMatchObject({ status: "met", evidence: "In Elm Heights Public Schools (Census Bureau boundaries)" });
  expect(r.text).toContain('misses "In the Elm Heights school district": In Lowland School District 2 (Census Bureau boundaries)');

  const details = await call<HomeDetails>("get_home_details", { id: idOf(404) });
  expect(details.text).toContain("- School district: Elm Heights Public Schools (Census Bureau boundary; the district serving the address, not a school's attendance zone)");
  const compared = await call<Comparison>("compare_homes", { ids: [idOf(404), idOf(101)] });
  expect(compared.text).toContain("- School district: A Elm Heights Public Schools | B Lowland School District 2");
});

test("when the listings provider fails, the search says so; it doesn't come back empty", async () => {
  try {
    down = 429;
    const limited = await call<SearchResult>("search_homes", { area: { zipCode: "80204" }, criteria: [] });
    expect(limited.isError).toBe(true);
    expect(limited.text).toBe("The listings provider is rate-limiting us; try again in a minute.");

    down = 500;
    const broken = await call<SearchResult>("search_homes", { area: { zipCode: "80205" }, criteria: [] });
    expect(broken.isError).toBe(true);
    expect(broken.text).toStartWith("Listings provider error");
    expect(broken.data.error).toBe(broken.text);
  } finally {
    down = undefined;
  }
});
