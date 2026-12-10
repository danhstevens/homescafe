// The search pipeline's paid lookups: which RentCast requests a search makes beyond the
// listings themselves, for which homes, and what it answers when one fails.
import { afterEach, expect, spyOn, test } from "bun:test";
import { config } from "../src/config.ts";
import { cachePut, DAY } from "../src/cache.ts";
import type { Listing } from "../src/data/rentcast.ts";
import { runSearch, type SearchArgs } from "../src/search.ts";
import { summarize } from "../src/summary.ts";
import type { CriterionInput } from "../src/engine/ledger.ts";
import { page, stubRentcast } from "./rentcast-stub.ts";

let rentcast: ReturnType<typeof stubRentcast> | undefined;
let quiet: { mockRestore(): void } | undefined;
const budgets = { recordBudget: config.recordBudget, estimateBudget: config.estimateBudget };
afterEach(() => { rentcast?.restore(); rentcast = undefined; quiet?.mockRestore(); quiet = undefined; Object.assign(config, budgets); });

// Each test searches its own ZIP, so nothing cached by one is visible to another.
let zip = 60_100;
const nextZip = () => String(++zip);
const idOf = (z: string, n: number) => `${n}-Oak-St,-Testville,-IL-${z}`;
const home = (z: string, n: number, extra: Partial<Listing> = {}): Listing => ({
  id: idOf(z, n), formattedAddress: `${n} Oak St, Testville, IL ${z}`, addressLine1: `${n} Oak St`, city: "Testville", state: "IL", zipCode: z,
  latitude: 41.9 + n / 10_000, longitude: -88.1, propertyType: "Single Family", bedrooms: 3, bathrooms: 2, squareFootage: 1_500 + n, yearBuilt: 1990,
  price: 300_000 + n * 1_000, daysOnMarket: n, ...extra,
});
const onRecord = (z: string, n: number) => { const { price: _p, daysOnMarket: _d, ...r } = home(z, n); return r; };
const must = (label: string, check: CriterionInput["check"]): CriterionInput => ({ label, tier: "listed", mode: "filter", check });
const nice = (label: string, check: CriterionInput["check"]): CriterionInput => ({ label, tier: "listed", mode: "preference", check });
const search = (z: string, criteria: CriterionInput[], market: "listed" | "all" = "listed") =>
  runSearch({ area: { zipCode: z }, intent: "buy", criteria, market, sort: "fit" } as SearchArgs);
const recordIds = () => rentcast!.paths().filter((p) => p.startsWith("/properties/")).map((p) => p.slice("/properties/".length));

test("homes that aren't listed are fetched narrowed by the size, age and bath must-haves, with room for near misses", async () => {
  const z = nextZip();
  rentcast = stubRentcast((url) => (url.pathname === "/v1/properties" ? page([onRecord(z, 1)], 1) : page([home(z, 2)], 1)));
  await search(z, [
    must("3+ beds", { kind: "field", field: "bedrooms", op: ">=", value: 3 }),
    must("2,000+ sqft", { kind: "field", field: "squareFootage", op: ">=", value: 2_000 }),
    must("Built 1990 or later", { kind: "field", field: "yearBuilt", op: ">=", value: 1990 }),
    must("2+ baths", { kind: "field", field: "bathrooms", op: ">=", value: 2 }),
    must("Lot under 10,000 sqft", { kind: "field", field: "lotSize", op: "<=", value: 10_000 }),
    nice("Under $400K", { kind: "field", field: "price", op: "<=", value: 400_000 }), // a nice-to-have narrows nothing
  ], "all");
  expect(rentcast.paths()).toEqual([
    `/listings/sale?status=Active&limit=500&zipCode=${z}&bedrooms=2:*&includeTotalCount=true&offset=0`,
    `/properties?limit=500&zipCode=${z}&bedrooms=2:*&squareFootage=1800:*&yearBuilt=1985:*&bathrooms=1.5:*&lotSize=*:11000&includeTotalCount=true&offset=0`,
  ]);
});

test("a must-have from public records is checked down the list, up to twice the budget, and never for every listing", async () => {
  const z = nextZip();
  config.recordBudget = 3;
  const listed = Array.from({ length: 12 }, (_, i) => home(z, i + 1));
  rentcast = stubRentcast((url) => (url.pathname === "/v1/listings/sale" ? page(listed, listed.length) : Response.json({ id: decodeURIComponent(url.pathname.split("/").pop()!), features: { pool: false, garage: true } })));

  const r = await search(z, [must("Pool", { kind: "record", feature: "pool" })]);
  // Best-ranked first (newest listing, at equal fit): three, and three more when those had no pool.
  expect(recordIds()).toEqual([1, 2, 3, 4, 5, 6].map((n) => idOf(z, n)));
  expect(r.totals).toMatchObject({ inArea: 12, confirmed: 0, unchecked: 6, nearMisses: 6 });
  expect(summarize(r)).toContain("6 more haven't been checked yet (Pool come from public records, looked up one home at a time for the homes shown); they are not matches, so don't call them that.");
});

test("a must-have records can't settle doesn't stop the lookups at the first screen: they go on down the list", async () => {
  const z = nextZip();
  config.recordBudget = 30;
  const listed = Array.from({ length: 40 }, (_, i) => home(z, i + 1));
  // Records that don't describe features (common for condos): every home stays unknown, and on screen.
  rentcast = stubRentcast((url) => (url.pathname === "/v1/listings/sale" ? page(listed, listed.length) : Response.json({ id: decodeURIComponent(url.pathname.split("/").pop()!) })));
  await search(z, [must("Pool", { kind: "record", feature: "pool" })]);
  expect(recordIds()).toHaveLength(40); // past the 25 on screen, within twice the budget
});

test("records already cached don't use up the lookup budget", async () => {
  const z = nextZip();
  config.recordBudget = 3;
  const listed = Array.from({ length: 12 }, (_, i) => home(z, i + 1));
  // The best-ranked four were looked up by an earlier search, and have no pool.
  for (const l of listed.slice(0, 4)) cachePut("record", l.id, { id: l.id, features: { pool: false } }, DAY);
  rentcast = stubRentcast((url) => (url.pathname === "/v1/listings/sale" ? page(listed, listed.length) : Response.json({ id: decodeURIComponent(url.pathname.split("/").pop()!), features: { pool: false } })));
  await search(z, [must("Pool", { kind: "record", feature: "pool" })]);
  // Twice the budget is six paid lookups, after the four free ones.
  expect(recordIds()).toEqual([5, 6, 7, 8, 9, 10].map((n) => idOf(z, n)));
});

test("a nice-to-have from public records is looked up for one budget's worth of the homes shown", async () => {
  const z = nextZip();
  config.recordBudget = 3;
  const listed = Array.from({ length: 12 }, (_, i) => home(z, i + 1));
  rentcast = stubRentcast((url) => (url.pathname === "/v1/listings/sale" ? page(listed, listed.length) : Response.json({ id: "x", features: { pool: true } })));
  const r = await search(z, [nice("Pool", { kind: "record", feature: "pool" })]);
  expect(recordIds()).toHaveLength(3);
  expect(r.totals).toMatchObject({ inArea: 12, matches: 12, confirmed: 12 }); // an unknown nice-to-have doesn't hold a home back
});

test("when record lookups start failing, the search stops asking and says those homes haven't been checked", async () => {
  const z = nextZip();
  const listed = Array.from({ length: 12 }, (_, i) => home(z, i + 1));
  rentcast = stubRentcast((url) => (url.pathname === "/v1/listings/sale" ? page(listed, listed.length) : new Response("unavailable", { status: 503 })));
  quiet = spyOn(console, "error").mockImplementation(() => {});

  const r = await search(z, [must("Garage", { kind: "record", feature: "garage" })]);
  expect(recordIds().length).toBeLessThanOrEqual(5); // the lookups in flight when the first one failed, and no more
  expect(r.totals).toMatchObject({ inArea: 12, confirmed: 0, unchecked: 12, nearMisses: 0 });
  expect(r.results[0]!.receipts[0]).toMatchObject({ status: "unknown", unchecked: true });
});

test("when price matters, unlisted homes on screen get a value estimate each, labeled as one; the rest stay unknown", async () => {
  const z = nextZip();
  config.estimateBudget = 2;
  const unlisted = [1, 2, 3].map((n) => onRecord(z, n));
  const asked: Record<string, string>[] = [];
  rentcast = stubRentcast((url) => {
    if (url.pathname === "/v1/listings/sale") return page([], 0);
    if (url.pathname === "/v1/properties") return page(unlisted, unlisted.length);
    asked.push(Object.fromEntries(url.searchParams));
    return url.searchParams.get("address")!.startsWith("1 Oak") ? Response.json({ price: 351_400, priceRangeLow: 330_000, priceRangeHigh: 372_000 }) : new Response("{}", { status: 404 });
  });

  const r = await search(z, [must("Under $400K", { kind: "field", field: "price", op: "<=", value: 400_000 })], "all");
  expect(rentcast.paths().filter((p) => p.startsWith("/avm/")).map((p) => p.split("?")[0])).toEqual(["/avm/value", "/avm/value"]);
  expect(asked[0]).toEqual({ address: `1 Oak St, Testville, IL ${z}`, compCount: "10", propertyType: "Single Family", bedrooms: "3", bathrooms: "2", squareFootage: "1501" });

  const card = (n: number) => r.offMarket.find((h) => h.id === idOf(z, n))!;
  expect(card(1)).toMatchObject({ offMarket: true, price: undefined, estimate: { value: 351_400, low: 330_000, high: 372_000 } });
  expect(card(1).receipts[0]).toMatchObject({ status: "met", evidence: "Est. $351K (automated value estimate, range $330K to $372K; not listed)" });
  // No estimate available, or past the budget: no price to judge, so unknown.
  expect(card(2).estimate).toBeUndefined();
  expect(card(2).receipts[0]).toMatchObject({ status: "unknown", evidence: "Not on the market, so no asking price" });
  expect(card(3).receipts[0]!.status).toBe("unknown");
  expect(summarize(r)).toContain("NOT ON THE MARKET, est. $351,400 (automated estimate)");
});

test("without a price criterion, no estimates are bought", async () => {
  const z = nextZip();
  rentcast = stubRentcast((url) => (url.pathname === "/v1/properties" ? page([onRecord(z, 1)], 1) : page([], 0)));
  const r = await search(z, [must("3+ beds", { kind: "field", field: "bedrooms", op: ">=", value: 3 })], "all");
  expect(r.offMarket).toHaveLength(1);
  expect(rentcast.paths().some((p) => p.startsWith("/avm/"))).toBe(false);
});

test("a monthly-payment must-have narrows the listings fetch by price and looks up tax only for homes it could still fit", async () => {
  const z = nextZip();
  config.recordBudget = 3;
  // $2,000 a month at 20% down and the assumed 6.5% covers principal and interest up to about $395K.
  const listed = [home(z, 1, { price: 300_000 }), home(z, 2, { price: 380_000 }), home(z, 3, { price: 390_000 }), home(z, 4, { price: 420_000 }), home(z, 5, { price: 470_000 })];
  rentcast = stubRentcast((url) => (url.pathname === "/v1/listings/sale" ? page(listed, listed.length)
    : Response.json({ id: decodeURIComponent(url.pathname.split("/").pop()!), propertyTaxes: { "2025": { year: 2025, total: 3_600 } } })));

  const r = await search(z, [must("Under $2,000 a month", { kind: "payment", maxMonthly: 2_000 })]);

  // The fetch stops 20% above the highest price whose principal and interest alone fit ($395,527).
  expect(rentcast.paths()[0]).toBe(`/listings/sale?status=Active&limit=500&zipCode=${z}&price=*:474632&includeTotalCount=true&offset=0`);
  // 4 and 5 are over on principal and interest alone: no lookup. 1, 2 and 3 get one each.
  expect(recordIds().sort()).toEqual([1, 2, 3].map((n) => idOf(z, n)));
  // With $300 a month of tax, only the $300K home stays under $2,000.
  expect(r.results.map((h) => h.id)).toEqual([idOf(z, 1)]);
  expect(r.results[0]!.receipts[0]).toMatchObject({ status: "met", evidence: "Est. $1,817/mo: $1,517 principal and interest + $300 property tax (2025 bill); no HOA fee listed (20% down, 6.5% assumed over 30 years)" });
  expect(r.totals).toMatchObject({ inArea: 5, confirmed: 1, unchecked: 0, nearMisses: 4 });
  expect(r.nearMisses.find((h) => h.id === idOf(z, 2))!.nearMiss!.gap).toBe("$221/mo over");
  expect(r.nearMisses.find((h) => h.id === idOf(z, 5))!.nearMiss!.gap).toBe("at least $377/mo over");
});

test("a parking space sold on its own isn't shown as a home; a unit that only sounds like one is", async () => {
  const z = nextZip();
  rentcast = stubRentcast(() => page([
    home(z, 1, { addressLine2: "Unit 116", propertyType: "Condo" }),
    home(z, 2, { addressLine2: "Unit PK099", bedrooms: undefined, bathrooms: undefined, squareFootage: undefined, price: 60_000 }),
    home(z, 3, { addressLine2: "Unit PK7", propertyType: "Condo" }), // has beds and a size: a home, whatever the unit is called
  ]));
  const r = await search(z, [must("Under $750K", { kind: "field", field: "price", op: "<=", value: 750_000 })]);
  const ids = [...r.results.flatMap((h) => [h.id, ...(h.units ?? []).map((u) => u.id)])];
  expect(ids).toContain(idOf(z, 1));
  expect(ids).toContain(idOf(z, 3));
  expect(ids).not.toContain(idOf(z, 2));
  expect(r.totals.inArea).toBe(2);
});
