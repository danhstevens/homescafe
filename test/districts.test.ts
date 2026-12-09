// School districts: Census Bureau boundaries say which district serves an address. The name
// the user gave is matched to the districts actually there, and an address in no mapped
// district is unknown. Nothing here rates a district or a school.
import { afterEach, expect, spyOn, test } from "bun:test";
import { districtArea, resolveArea, UserError } from "../src/area.ts";
import { cachePut, DAY } from "../src/cache.ts";
import { describeDistricts, districtsAt, matchDistricts, toDistrict, type District, type DistrictShape } from "../src/data/districts.ts";
import type { Listing } from "../src/data/rentcast.ts";
import { buildComparison, type Home } from "../src/compare.ts";
import { enrich } from "../src/engine/enrich.ts";
import { evaluate } from "../src/engine/evaluate.ts";
import { normalizeLedger } from "../src/engine/ledger.ts";
import { relaxations } from "../src/engine/relax.ts";
import { bboxOf, haversine, M_PER_MILE, tilesFor, type LatLng } from "../src/geo.ts";

// A made-up corner of New Mexico: one unified district with an enclave cut out of it,
// and next to it an elementary district and the high school district that overlaps it.
const box = (minLng: number, minLat: number, maxLng: number, maxLat: number): [number, number][] =>
  [[minLng, minLat], [maxLng, minLat], [maxLng, maxLat], [minLng, maxLat], [minLng, minLat]];
const shapeOf = (...rings: [number, number][][]): DistrictShape => ({ rings, bbox: bboxOf(rings.flat().map(([lng, lat]) => ({ lat, lng })))! });

const RIO: District = { geoid: "3500010", name: "Rio Verde Public Schools", level: "unified", grades: "PK-12" };
const MESA_EL: District = { geoid: "3500020", name: "Mesa Elementary School District", level: "elementary", grades: "K-8" };
const MESA_HI: District = { geoid: "3500030", name: "Mesa Union High School District", level: "secondary", grades: "9-12" };
const RIO_SHAPE = shapeOf(box(-106.69, 35.01, -106.61, 35.09), box(-106.66, 35.04, -106.64, 35.06));
const SHAPES: [District, DistrictShape][] = [
  [RIO, RIO_SHAPE],
  [MESA_EL, shapeOf(box(-106.59, 35.01, -106.51, 35.09))],
  [MESA_HI, shapeOf(box(-106.59, 35.01, -106.51, 35.19))],
];

const IN_RIO = { lat: 35.02, lng: -106.68 };
const IN_ENCLAVE = { lat: 35.05, lng: -106.65 };
const IN_MESA = { lat: 35.05, lng: -106.55 };
const OFF_THE_MAP = { lat: 35.15, lng: -106.65 };

/** Stands in for the Census service: the districts touching each map tile, and each one's boundary. */
function mapDistricts(around: LatLng[], shapes = SHAPES) {
  for (const t of tilesFor(bboxOf(around)!, 0.2)) cachePut("districts", t.key, shapes.map(([d]) => d), DAY);
  for (const [d, s] of shapes) cachePut("district-shape", `${d.level}:${d.geoid}`, s, DAY);
}
const HERE = [IN_RIO, IN_ENCLAVE, IN_MESA, OFF_THE_MAP];

let fetchWas: typeof fetch | undefined;
afterEach(() => { if (fetchWas) globalThis.fetch = fetchWas; fetchWas = undefined; });

// --- Reading the Census service ---------------------------------------------------

const FEATURES: [string, Parameters<typeof toDistrict>[0], District | null][] = [
  ["a unified district, with its grades", { GEOID: "0802910", NAME: "Cherry Creek School District 5", LOGRADE: "PK", HIGRADE: "12" }, { geoid: "0802910", name: "Cherry Creek School District 5", level: "unified", grades: "PK-12" }],
  ["grades are written the way people say them", { GEOID: "0626280", NAME: "Mountain View Whisman Elementary School District", LOGRADE: "KG", HIGRADE: "08" }, { geoid: "0626280", name: "Mountain View Whisman Elementary School District", level: "unified", grades: "K-8" }],
  ["no grades on file", { GEOID: "0800001", NAME: "Somewhere School District" }, { geoid: "0800001", name: "Somewhere School District", level: "unified" }],
  ["the Census placeholder for land with no district is not a district", { GEOID: "0699997", NAME: "School District Not Defined", LOGRADE: "KG", HIGRADE: "12" }, null],
  ["a feature with no id", { NAME: "Nameless" }, null],
  ["a feature with no name", { GEOID: "0800002", NAME: " " }, null],
];
for (const [name, attrs, want] of FEATURES) {
  test(`Census feature: ${name}`, () => expect(toDistrict(attrs, "unified")).toEqual(want));
}

test("each home is in the district whose boundary contains it; an enclave or unmapped land is in none", async () => {
  mapDistricts(HERE);
  expect(await districtsAt([IN_RIO, IN_ENCLAVE, IN_MESA, OFF_THE_MAP])).toEqual([[RIO], [], [MESA_EL, MESA_HI], []]);
  expect(await districtsAt([])).toEqual([]);
});

test("an area's districts cost a few requests once, then none", async () => {
  const at = { lat: 44.05, lng: -100.05 }; // nowhere another test has looked
  const boundary = box(-100.1, 44.0, -100.0, 44.1);
  const asked: { layer: string; q: Record<string, string>; agent: string | null }[] = [];
  fetchWas = globalThis.fetch;
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    const m = url.href.match(/^https:\/\/tigerweb\.geo\.census\.gov\/arcgis\/rest\/services\/TIGERweb\/School\/MapServer\/(\d)\/query\?/);
    if (!m) throw new Error(`unexpected request ${url}`);
    const q = Object.fromEntries(url.searchParams);
    asked.push({ layer: m[1]!, q, agent: new Headers(init?.headers).get("User-Agent") });
    if (m[1] !== "0") return Response.json({ features: [] });
    const prairie = { GEOID: "4600100", NAME: "Prairie School District 1", LOGRADE: "KG", HIGRADE: "12" };
    if (q.where === "GEOID='4600100'") return Response.json({ features: [{ attributes: prairie, geometry: { rings: [boundary] } }] });
    return Response.json({ features: [{ attributes: prairie }, { attributes: { GEOID: "4699997", NAME: "School District Not Defined" } }] });
  }) as unknown as typeof fetch;

  const prairie: District = { geoid: "4600100", name: "Prairie School District 1", level: "unified", grades: "K-12" };
  expect(await districtsAt([at])).toEqual([[prairie]]);
  expect(await districtsAt([at, { lat: 44.15, lng: -100.05 }])).toEqual([[prairie], []]);

  // Which districts touch the map tile (one request per kind of district), then the one boundary.
  expect(asked.map((a) => a.layer).sort()).toEqual(["0", "0", "1", "2"]);
  expect(asked.find((a) => a.q.geometry)!.q).toEqual({
    geometry: JSON.stringify({ xmin: -100.2, ymin: 44, xmax: -100, ymax: 44.2, spatialReference: { wkid: 4326 } }),
    geometryType: "esriGeometryEnvelope", inSR: "4326", spatialRel: "esriSpatialRelIntersects", where: "1=1",
    outFields: "GEOID,NAME,LOGRADE,HIGRADE", returnGeometry: "false", f: "json",
  });
  expect(asked.find((a) => a.q.where !== "1=1")!.q).toEqual({
    where: "GEOID='4600100'", outFields: "GEOID,NAME,LOGRADE,HIGRADE", returnGeometry: "true", outSR: "4326", geometryPrecision: "5", f: "json",
  });
  expect(asked.every((a) => a.agent?.startsWith("HomesCafe"))).toBe(true);
});

test("a district list the service cut short is an error, never a home wrongly shown outside its district", async () => {
  fetchWas = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({ features: [], exceededTransferLimit: true })) as unknown as typeof fetch;
  await expect(districtsAt([{ lat: 47.05, lng: -110.05 }])).rejects.toThrow("school district list was cut short");
});

// --- Matching the name the user said -------------------------------------------------

const METRO = [
  "Adams 12 Five Star Schools", "Adams County School District 14", "Adams-Arapahoe School District 28J", "Cherry Creek School District 5",
  "Denver County School District 1", "Jefferson County School District R-1", "St. Vrain Valley School District RE-1J", "School District 27J",
  "Austin Independent School District", "Los Angeles Unified School District", "Washington Elementary School District", "Lake Washington Elementary School District",
].map((name) => ({ name }));

const SAID: [string, string[]][] = [
  ["Cherry Creek", ["Cherry Creek School District 5"]],
  ["the Cherry Creek school district", ["Cherry Creek School District 5"]],
  ["Cherry Creek Schools", ["Cherry Creek School District 5"]],
  ["Denver Public Schools", ["Denver County School District 1"]],
  ["Jefferson County", ["Jefferson County School District R-1"]],
  ["Adams 12", ["Adams 12 Five Star Schools"]],
  ["27J", ["School District 27J"]],
  ["Austin ISD", ["Austin Independent School District"]],
  ["Los Angeles Unified", ["Los Angeles Unified School District"]],
  ["Saint Vrain Valley", ["St. Vrain Valley School District RE-1J"]],
  // A name several districts share finds them all, so the user can be asked which.
  ["Adams", ["Adams 12 Five Star Schools", "Adams County School District 14", "Adams-Arapahoe School District 28J"]],
  // A district named exactly that wins over a longer name that contains it.
  ["Washington Elementary School District", ["Washington Elementary School District"]],
  // Nicknames and abbreviations aren't guessed at.
  ["Jeffco", []],
  ["LAUSD", []],
  ["Cherry Hills", []],
  ["the school district", []],
];
for (const [said, want] of SAID) {
  test(`"${said}" means ${want.length ? want.join(" / ") : "no district here"}`, () => expect(matchDistricts(said, METRO).map((d) => d.name)).toEqual(want));
}

test("a home's districts read as one name, or as the elementary and high school pair with their grades", () => {
  expect(describeDistricts([RIO])).toBe("Rio Verde Public Schools");
  expect(describeDistricts([MESA_EL, MESA_HI])).toBe("Mesa Elementary School District (K-8) and Mesa Union High School District (9-12)");
});

// --- As a criterion -------------------------------------------------------------------

const home = (id: string, p: LatLng): Listing => ({ id, formattedAddress: id, latitude: p.lat, longitude: p.lng, price: 400_000 });
const HOMES = [home("in-rio", IN_RIO), home("in-mesa", IN_MESA), home("in-enclave", IN_ENCLAVE)];
const wants = (name: string) => normalizeLedger([{ label: `In the ${name} school district`, tier: "judged", mode: "filter", check: { kind: "schoolDistrict", name } }]);

async function check(name: string) {
  const quiet = [spyOn(console, "log").mockImplementation(() => {}), spyOn(console, "error").mockImplementation(() => {})];
  const ledger = wants(name);
  const en = await enrich(HOMES, ledger, undefined, 1000);
  quiet.forEach((q) => q.mockRestore());
  const rows = evaluate(HOMES, ledger, "buy", { computed: en.computed, pending: en.pending });
  return { ledger, en, rows, id: ledger[0]!.id, receipts: Object.fromEntries(rows.map((e) => [e.listing.id, e.receipts[0]!])) };
}

test("a school district is a measurement from boundaries, not a judgment, and naming one isn't declined", () => {
  const [c] = wants("Cherry Creek");
  expect(c).toMatchObject({
    tier: "computed", mode: "filter", check: { kind: "schoolDistrict", name: "Cherry Creek" },
    method: "Census Bureau school district boundaries: which district serves the address, not a school's attendance zone or a rating",
  });
  expect(c!.declined).toBeUndefined();
});

test("a home passes when it is inside the district the user named, and the receipt names the district it is in", async () => {
  mapDistricts(HERE);
  const { id, en, rows, receipts, ledger } = await check("Rio Verde");
  expect(receipts["in-rio"]).toEqual({ criterionId: id, status: "met", value: undefined, evidence: "In Rio Verde Public Schools (Census Bureau boundaries)" });
  expect(receipts["in-mesa"]).toEqual({ criterionId: id, status: "missed", value: undefined, evidence: "In Mesa Elementary School District (K-8) and Mesa Union High School District (9-12) (Census Bureau boundaries)" });
  // No boundary there: unknown, which is not a pass.
  expect(receipts["in-enclave"]).toEqual({ criterionId: id, status: "unknown", value: undefined, evidence: "No school district boundary is mapped at this spot (Census Bureau)" });
  expect(rows.map((e) => [e.listing.id, e.misses.length, e.unverified.length])).toEqual([["in-rio", 0, 0], ["in-mesa", 1, 0], ["in-enclave", 0, 1]]);
  // The ledger says which district the name was read as.
  expect(en.methods.get(id)).toBe("Census Bureau school district boundaries, counting Rio Verde Public Schools; a district, not a school's attendance zone or a rating");
  // A district can't be loosened a step; the one way to open the list up is to make it a nice-to-have.
  expect(relaxations(rows, ledger, "buy", new Set())).toEqual([
    { criterionId: id, label: 'Make "In the Rio Verde school district" a nice-to-have', adds: 1, atLeast: undefined, change: { mode: "preference" } },
  ]);
});

test("either of a home's two districts counts: the elementary one or the high school one", async () => {
  mapDistricts(HERE);
  expect((await check("Mesa Union High")).receipts["in-mesa"]!.status).toBe("met");
  expect((await check("Mesa Elementary")).receipts["in-mesa"]!.status).toBe("met");
  const both = await check("Mesa");
  expect(both.receipts["in-mesa"]!.status).toBe("met");
  expect(both.en.methods.get(both.id)).toContain("counting Mesa Elementary School District; Mesa Union High School District;");
});

test("a name no district here has fails every home, and the ledger lists the districts that are here", async () => {
  mapDistricts(HERE);
  const { id, en, receipts } = await check("Jeffco");
  expect(receipts["in-rio"]!.status).toBe("missed");
  expect(receipts["in-mesa"]!.status).toBe("missed");
  expect(en.methods.get(id)).toBe('Census Bureau school district boundaries. No district named "Jeffco" covers these homes; the districts here are Mesa Elementary School District; Mesa Union High School District; Rio Verde Public Schools');
});

test("when the Census service can't be reached, the district is unchecked with the reason, not a miss", async () => {
  const far = [home("in-maine", { lat: 45.05, lng: -69.05 })]; // nothing stored here, and the network is off
  const ledger = wants("Rio Verde");
  const quiet = [spyOn(console, "log").mockImplementation(() => {}), spyOn(console, "error").mockImplementation(() => {})];
  const en = await enrich(far, ledger, undefined, 1000);
  quiet.forEach((q) => q.mockRestore());
  const [row] = evaluate(far, ledger, "buy", { computed: en.computed, pending: en.pending });
  expect(row!.receipts[0]).toEqual({ criterionId: ledger[0]!.id, status: "unknown", evidence: "Couldn't reach Census school district boundaries right now", unchecked: true });
  expect(row!.misses).toEqual([]);
});

// --- As the search area ---------------------------------------------------------------

test("a district as the area: fetch a circle that covers its boundary, keep the homes inside it", () => {
  const a = districtArea(RIO, RIO_SHAPE, "NM");
  expect(a.label).toBe("in Rio Verde Public Schools, NM");
  expect(a.note).toBe("Homes inside the Census Bureau's boundary for Rio Verde Public Schools (grades PK-12). That is the district serving the address, not a particular school's attendance zone.");
  expect(a.shape).toEqual({ rings: RIO_SHAPE.rings });

  if (a.fetch.kind !== "radius") throw new Error("expected a radius fetch");
  const mid = { lat: a.fetch.latitude, lng: a.fetch.longitude };
  expect(mid).toEqual({ lat: 35.05, lng: -106.65 });
  const corner = haversine(mid, { lat: 35.09, lng: -106.69 }) / M_PER_MILE;
  expect(a.fetch.radiusMiles).toBeGreaterThanOrEqual(corner);
  expect(a.fetch.radiusMiles).toBeLessThan(corner + 0.1);

  expect([IN_RIO, IN_ENCLAVE, IN_MESA, OFF_THE_MAP].map((p) => a.keep!(p))).toEqual([true, false, false, false]);
});

test("a district too big for one search says to search a city inside it with the district as a must-have", () => {
  const huge = shapeOf(box(-108, 34, -106, 36));
  expect(() => districtArea(RIO, huge, "NM")).toThrow(new UserError("Rio Verde Public Schools is too big to search in one go. Search a city or ZIP code inside it and add the district as a must-have."));
});

test("a district named as the area is found by name in its state", async () => {
  cachePut("districts-state", "35", [RIO, MESA_EL, MESA_HI], DAY);
  cachePut("district-shape", "unified:3500010", RIO_SHAPE, DAY);
  expect((await resolveArea({ schoolDistrict: " Rio Verde ", state: "nm" })).label).toBe("in Rio Verde Public Schools, NM");
  // It is the area even with a city alongside; a district within a city is a criterion instead.
  expect((await resolveArea({ schoolDistrict: "Rio Verde Public Schools", state: "NM", city: "Albuquerque" })).label).toBe("in Rio Verde Public Schools, NM");
});

test("a district that can't be pinned down is a question for the user, not a guess", async () => {
  cachePut("districts-state", "35", [RIO, MESA_EL, MESA_HI], DAY);
  await expect(resolveArea({ schoolDistrict: "Rio Verde" })).rejects.toThrow(new UserError('Which state is the "Rio Verde" school district in? Give the 2-letter state code with it.'));
  await expect(resolveArea({ schoolDistrict: "Mesa", state: "NM" })).rejects.toThrow(new UserError(
    '"Mesa" matches 2 school districts in NM: Mesa Elementary School District; Mesa Union High School District. Ask which one and pass its full name. If two share a name, search a city or ZIP code inside the right one and add the district as a must-have.'));
  await expect(resolveArea({ schoolDistrict: "Hogwarts", state: "NM" })).rejects.toThrow(new UserError(
    'No school district named "Hogwarts" in NM (Census Bureau). Check the district\'s official name, or search by city and state or a ZIP code.'));
  await expect(resolveArea({ schoolDistrict: "Rio Verde", state: "ZZ" })).rejects.toThrow('No school district named "Rio Verde" in ZZ');
});

test("when the Census service is down, a district search says so and offers a city or ZIP", async () => {
  const quiet = spyOn(console, "error").mockImplementation(() => {});
  await expect(resolveArea({ schoolDistrict: "Laramie County", state: "WY" })).rejects.toThrow(new UserError(
    'Couldn\'t look up the "Laramie County" school district right now. Try again in a minute, or search by city and state or a ZIP code.'));
  quiet.mockRestore();
});

// --- In a comparison ------------------------------------------------------------------

test("a comparison shows each home's district, and leaves the row out when none is known", () => {
  const listing = (id: string): Listing => ({ id, formattedAddress: `${id} Main St`, latitude: 35.02, longitude: -106.68, price: 400_000 });
  const h = (id: string, districts?: District[]): Home => ({ id, listing: listing(id), record: null, around: { places: new Map(), districts } });
  const row = (homes: Home[]) => buildComparison("buy", homes).sections.flatMap((s) => s.rows).find((r) => r.label === "School district");
  expect(row([h("A", [RIO]), h("B", [MESA_EL, MESA_HI])])).toMatchObject({
    differs: true,
    cells: [{ text: "Rio Verde Public Schools" }, { text: "Mesa Elementary School District (K-8) and Mesa Union High School District (9-12)" }],
  });
  expect(row([h("A", [RIO]), h("B")])!.cells.map((c) => c.text)).toEqual(["Rio Verde Public Schools", "—"]);
  expect(row([h("A"), h("B", [])])).toBeUndefined();
});
