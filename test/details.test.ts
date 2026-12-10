// "Tell me more about this one": everything known about one home, and nothing that isn't.
import { FLOOD_CACHE } from "../src/data/flood.ts";
import { afterEach, expect, spyOn, test } from "bun:test";
import { cachePut, DAY } from "../src/cache.ts";
import type { Listing } from "../src/data/rentcast.ts";
import { DETAILS_REPLY_STYLE, detailsText, homeDetails, rememberHome } from "../src/details.ts";
import { bboxOf, expand, M_PER_MILE, tilesFor, type LatLng } from "../src/geo.ts";
import { stubRentcast } from "./rentcast-stub.ts";

let rentcast: ReturnType<typeof stubRentcast> | undefined;
let quiet: { mockRestore(): void } | undefined;
afterEach(() => { rentcast?.restore(); rentcast = undefined; quiet?.mockRestore(); quiet = undefined; });
/** RentCast's property-record endpoint, answering from `records` by home id. */
const records = (byId: Record<string, object | number>) => {
  rentcast = stubRentcast((url) => {
    const r = byId[decodeURIComponent(url.pathname.split("/").pop()!)];
    return typeof r === "number" ? new Response("error", { status: r }) : r ? Response.json(r) : new Response("{}", { status: 404 });
  });
  return rentcast;
};

const AT = { lat: 37.05, lng: -93.05 };
const listed = (id: string, extra: Partial<Listing> = {}): Listing => ({
  id, formattedAddress: `${id}, Springfield, MO 65807`, addressLine1: id, city: "Springfield", state: "MO", zipCode: "65807",
  latitude: AT.lat, longitude: AT.lng, propertyType: "Single Family", bedrooms: 3, bathrooms: 2, squareFootage: 1_850, lotSize: 9_100, yearBuilt: 1978,
  price: 325_000, daysOnMarket: 9, listedDate: "2026-11-30T00:00:00.000Z", ...extra,
});

/** Everything the surroundings lookups will read for this spot, as the sources would have answered. */
function mapSurroundings(p: LatLng) {
  const tiles = (size: number, reach: number) => tilesFor(expand(bboxOf([p])!, reach), size);
  const at = (name: string, dLat: number) => ({ name, bbox: { minLat: p.lat + dLat, maxLat: p.lat + dLat, minLng: p.lng, maxLng: p.lng } });
  const sq = { rings: [[[-93.1, 37.0], [-93.0, 37.0], [-93.0, 37.1], [-93.1, 37.1], [-93.1, 37.0]]], bbox: { minLat: 37.0, maxLat: 37.1, minLng: -93.1, maxLng: -93.0 } };
  for (const t of tiles(0.1, 0)) cachePut(FLOOD_CACHE, t.key, { zones: [{ zone: "AE", subtype: null, sfha: true, ...sq }], panels: [{ id: "29077C0339E", effective: null, ...sq }] }, DAY);
  const road = [{ lat: p.lat + 0.004, lng: p.lng - 0.05 }, { lat: p.lat + 0.004, lng: p.lng + 0.05 }];
  for (const t of tiles(0.1, 1600)) cachePut("roads", t.key, [{ name: "James River Fwy", kind: "highway", path: road, bbox: bboxOf(road)! }], DAY);
  const places: Record<string, ReturnType<typeof at>[]> = { grocery: [at("Price Cutter", 0.0004)], park: [at("Nathanael Greene Park", 0.006)], school: [at("", 0.002)] };
  for (const cat of ["grocery", "park", "school", "playground", "cafe", "rail_station", "trailhead", "hospital"]) {
    for (const t of tiles(0.2, 2 * M_PER_MILE)) cachePut("places", `${cat}|${t.key}`, places[cat] ?? [], DAY);
  }
  const district = { geoid: "2928860", name: "Springfield R-XII School District", level: "unified", grades: "PK-12" };
  for (const t of tiles(0.2, 0)) cachePut("districts", t.key, [district], DAY);
  cachePut("district-shape", "unified:2928860", sq, DAY);
}

test("a listed home: the listing, its public record, its price history and what's around it, each labeled with where it came from", async () => {
  const id = "1 Details Way";
  rememberHome("buy", listed(id, {
    hoa: { fee: 40 }, estimate: { value: 318_000, low: 301_000, high: 335_000 },
    history: { "2026-11-30": { listedDate: "2026-11-30T00:00:00.000Z", price: 325_000 }, "2025-04-02": { listedDate: "2025-04-02T00:00:00.000Z", price: 339_000, removedDate: "2025-07-15T00:00:00.000Z" } },
  } as Partial<Listing>));
  records({ [id]: {
    id, subdivision: "Ravenwood", zoning: "R-SF", lastSalePrice: 212_000, lastSaleDate: "2017-06-09T00:00:00.000Z",
    owner: { names: ["Pat Owner"] },
    features: { garage: true, garageSpaces: 2, garageType: "Attached", pool: false, fireplace: true, fireplaceType: "Masonry", cooling: true, coolingType: "Central", heating: true, floorCount: 1, architectureType: "Ranch", exteriorType: "Brick", roofType: "Asphalt", foundationType: "Slab", viewType: "Cul-de-sac" },
    propertyTaxes: { "2024": { year: 2024, total: 2_210 }, "2025": { year: 2025, total: 2_304.6 } },
    taxAssessments: { "2025": { year: 2025, value: 41_800 } },
  } });
  mapSurroundings(AT);

  const d = await homeDetails({ id, intent: "buy" });
  expect(detailsText(d)).toBe([
    "1 Details Way, Springfield, MO 65807 (For sale)",
    "Single Family, 3 bed, 2 bath, 1,850 sqft, 9,100 sqft lot, built 1978, 1 story, HOA $40/mo",
    "Price and history:",
    "- Asking $325K, 9 days on market (listed 2026-11-30)",
    "- Automated value estimate $318K (range $301K to $335K); not an asking price",
    "- Last sold for $212K on 2017-06-09 (public record)",
    "- Property tax $2,305 in 2025",
    "- Assessed at $42K in 2025 (assessed value, often below market)",
    "- Listed 2 times since 2025: 2026-11-30 at $325K; 2025-04-02 at $339K (off 2025-07-15)",
    "Features (public record):",
    "- Garage, 2 spaces (attached)",
    "- No pool",
    "- Fireplace (masonry)",
    "- Cooling: Central",
    "- Heating: type not stated",
    "- Style: Ranch",
    "- Exterior: Brick",
    "- Roof: Asphalt",
    "- Foundation: Slab",
    "- View: Cul-de-sac",
    "- Subdivision: Ravenwood",
    "- Zoning: R-SF",
    "Surroundings (OpenStreetMap, FEMA, Census; straight-line distances):",
    "- School district: Springfield R-XII School District (Census Bureau boundary; the district serving the address, not a school's attendance zone)",
    "- In FEMA high-risk flood zone AE",
    "- Nearest major road: James River Fwy, 0.3 mi",
    "- Grocery store: Price Cutter, 146 ft",
    "- Park: Nathanael Greene Park, 0.4 mi",
    "- School: Unnamed school, 730 ft",
    "Only state what's listed here; anything not listed is unknown.",
    DETAILS_REPLY_STYLE,
  ].join("\n"));
  expect(detailsText(d)).toContain("Don't add a listing card, photo gallery or listing details from the web");

  expect(d).toMatchObject({ view: "details", id, status: "For sale", price: 325_000, notes: [] });
  expect(d.links.map((l) => l.label)).toEqual(["Search on Zillow", "Search on Google"]);
  expect(d.photos!.satellite).toContain("/img/sat/37.05000,-93.05000.jpg");
  expect(JSON.stringify(d)).not.toContain("Pat Owner"); // owner names are never stored or returned

  // Asked again: the record isn't fetched twice.
  await homeDetails({ id, intent: "buy" });
  expect(rentcast!.calls).toHaveLength(1);
});

test("a rental reads as a rental: monthly rent, and a rent estimate labeled as one", async () => {
  const id = "2 Rental Row";
  rememberHome("rent", listed(id, { price: 1_850, estimate: { value: 1_790 }, daysOnMarket: undefined, listedDate: undefined }));
  records({});
  quiet = spyOn(console, "error").mockImplementation(() => {});
  const d = await homeDetails({ id, intent: "rent" });
  expect(d.status).toBe("For rent");
  expect(d.sale).toEqual(["Asking $1,850/mo", "Automated rent estimate $1,790/mo; not an asking price"]);
});

test("with no public record, features are unknown and the answer says so instead of listing none", async () => {
  const id = "3 No Record Rd";
  rememberHome("buy", listed(id, { latitude: undefined, longitude: undefined }));
  records({});
  const d = await homeDetails({ id, intent: "buy" });
  expect(d.features).toEqual([]);
  expect(d.surroundings).toEqual([]); // no coordinates: nothing measured, nothing guessed
  expect(d.photos).toBeUndefined();
  expect(d.notes).toEqual(["No public property record found, so features like garage and pool are unknown."]);
  expect(detailsText(d)).not.toContain("Features (public record)");
});

test("when the record lookup fails, the listing is still shown and the gap is named", async () => {
  const id = "4 Outage Ct";
  rememberHome("buy", listed(id, { latitude: undefined, longitude: undefined }));
  records({ [id]: 500 });
  quiet = spyOn(console, "error").mockImplementation(() => {});
  const d = await homeDetails({ id, intent: "buy" });
  expect(d.address).toBe("4 Outage Ct, Springfield, MO 65807");
  expect(d.notes).toEqual(["Public record lookup failed; features may be incomplete.", "No public property record found, so features like garage and pool are unknown."]);
});

test("a home that wasn't in a recent search is described from its public record, as not on the market", async () => {
  const id = "5-Elsewhere-Ln,-Springfield,-MO-65807";
  records({ [id]: { id, formattedAddress: "5 Elsewhere Ln, Springfield, MO 65807", propertyType: "Single Family", bedrooms: 4, bathrooms: 3, squareFootage: 2_400, yearBuilt: 2001, lastSalePrice: 410_000, lastSaleDate: "2022-03-01T00:00:00.000Z", features: { garage: false, cooling: false } } });
  const d = await homeDetails({ id, intent: "buy" });
  expect(d).toMatchObject({ status: "Not on the market", address: "5 Elsewhere Ln, Springfield, MO 65807", price: undefined });
  expect(d.facts).toEqual(["Single Family", "4 bed", "3 bath", "2,400 sqft", "built 2001"]);
  expect(d.features).toEqual(["No garage", "No cooling on record"]);
  expect(d.sale).toEqual(["Last sold for $410K on 2022-03-01 (public record)"]); // no asking price to state
  expect(d.notes[0]).toBe("This home wasn't in a recent search, so listing details (asking price, days on market) aren't loaded; showing the public record.");
});

test("an id that matches nothing is an error that says where ids come from", async () => {
  records({});
  const d = await homeDetails({ id: "not-a-home-id", intent: "buy" });
  expect(d.error).toBe("No home with that id. Use an id from the latest search results.");
  expect(detailsText(d)).toBe(d.error!);
});

test("surroundings that can't be looked up are left out and named as still loading, never filled in", async () => {
  const id = "6 Offline Ave";
  rememberHome("buy", listed(id, { latitude: 46.05, longitude: -112.05 })); // nothing stored here, and the network is off
  records({});
  const d = await homeDetails({ id, intent: "buy" });
  expect(d.surroundings).toEqual([]);
  expect(d.notes).toContain("Nearby places are still loading for this area; ask again in a minute.");
});
