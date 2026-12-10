import { afterEach, expect, setSystemTime, test } from "bun:test";
import { DAY } from "../src/cache.ts";
import { rentcastUsage } from "../src/data/quota.ts";
import { getListings, RentCastError, type Area, type Listing, type Prefilter } from "../src/data/rentcast.ts";
import { errorResult } from "../src/search.ts";
import { page, stubRentcast } from "./rentcast-stub.ts";

let stub: ReturnType<typeof stubRentcast> | undefined;
afterEach(() => {
  stub?.restore();
  stub = undefined;
  setSystemTime();
});

// Each test searches its own ZIP, so nothing cached by one test is visible to another.
let zip = 80_000;
const anArea = (): Area => ({ kind: "zip", zipCode: String(++zip) });

const home = (i: number, extra: Partial<Listing> = {}): Listing =>
  ({ id: `${i}-Test-St`, formattedAddress: `${i} Test St`, latitude: 39.7, longitude: -105, bedrooms: 3, price: 500_000, ...extra });
const homes = (from: number, n: number) => Array.from({ length: n }, (_, i) => home(from + i));
const offsetOf = (url: URL) => Number(url.searchParams.get("offset"));

const SF = "Single Family";

/** After fetching an area with `have`, does a search that needs `need` reuse those listings? */
const REUSE: [what: string, have: Prefilter, need: Prefilter, reused: boolean][] = [
  ["the same filters", { priceMax: 900_000, bedroomsMin: 2 }, { priceMax: 900_000, bedroomsMin: 2 }, true],
  ["a lower budget", { priceMax: 900_000 }, { priceMax: 700_000 }, true],
  ["a higher budget", { priceMax: 900_000 }, { priceMax: 950_000 }, false],
  ["no budget at all", { priceMax: 900_000 }, {}, false],
  ["a higher price floor", { priceMin: 200_000 }, { priceMin: 300_000 }, true],
  ["a lower price floor", { priceMin: 200_000 }, { priceMin: 100_000 }, false],
  ["more bedrooms", { bedroomsMin: 2 }, { bedroomsMin: 3 }, true],
  ["fewer bedrooms", { bedroomsMin: 2 }, { bedroomsMin: 1 }, false],
  ["no bedroom minimum", { bedroomsMin: 2 }, {}, false],
  ["fewer property types", { propertyTypes: [SF, "Condo"] }, { propertyTypes: ["Condo"] }, true],
  ["another property type", { propertyTypes: [SF] }, { propertyTypes: [SF, "Townhouse"] }, false],
  ["any property type", { propertyTypes: [SF] }, {}, false],
  ["new filters on an unfiltered fetch", {}, { priceMax: 500_000, bedroomsMin: 4, propertyTypes: ["Condo"] }, true],
  ["one filter tighter and one looser", { priceMax: 900_000, bedroomsMin: 3 }, { priceMax: 700_000, bedroomsMin: 2 }, false],
];

for (const [what, have, need, reused] of REUSE) {
  test(`refining to ${what} ${reused ? "reuses the listings already fetched" : "fetches again"}`, async () => {
    stub = stubRentcast(() => page([home(1)]));
    const area = anArea();
    await getListings("buy", area, have);
    const second = await getListings("buy", area, need);
    expect(stub.calls.length).toBe(reused ? 1 : 2);
    // The caller learns which prefilter the listings came from, so it knows what they can't contain.
    expect(second.pre).toEqual(reused ? have : need);
  });
}

test("a search fetches with the looser prefilter, so near misses and later refinements are already there", async () => {
  stub = stubRentcast(() => page([home(1), home(2, { price: 820_000 })]));
  const area: Area = { kind: "city", city: "denver test", state: "co" };
  const first = await getListings("buy", area, { priceMax: 700_000, bedroomsMin: 3, propertyTypes: [SF] }, { priceMax: 900_000, bedroomsMin: 2, propertyTypes: [SF, "Condo"] });
  expect(first.listings.map((l) => l.id)).toEqual(["1-Test-St", "2-Test-St"]);
  await getListings("buy", area, { priceMax: 850_000, bedroomsMin: 2, propertyTypes: ["Condo"] });
  expect(stub.paths()).toEqual([
    "/listings/sale?status=Active&limit=500&city=Denver+Test&state=CO&price=*:900000&bedrooms=2:*&propertyType=Single+Family|Condo&includeTotalCount=true&offset=0",
  ]);
});

test("rentals and sales in the same area are separate searches", async () => {
  stub = stubRentcast(() => page([home(1)]));
  const area = anArea();
  await getListings("buy", area, {});
  await getListings("rent", area, {});
  await getListings("rent", area, { priceMax: 3_000 });
  expect(stub.calls.map((u) => u.pathname)).toEqual(["/v1/listings/sale", "/v1/listings/rental/long-term"]);
});

test("fetches every page the first one says exists, and counts each request", async () => {
  stub = stubRentcast((url) => page(homes(offsetOf(url), offsetOf(url) === 1000 ? 200 : 500), 1200));
  const before = rentcastUsage().used;
  const r = await getListings("buy", anArea(), {}, {}, 4);
  expect(stub.calls.map(offsetOf)).toEqual([0, 500, 1000]);
  expect(r).toMatchObject({ totalAvailable: 1200, truncated: false });
  expect(r.listings.length).toBe(1200);
  expect(rentcastUsage().used - before).toBe(3);
});

test("an area that fills its last page exactly doesn't cost a request for an empty one", async () => {
  stub = stubRentcast((url) => page(homes(offsetOf(url), 500), 1000));
  const r = await getListings("buy", anArea(), {}, {}, 4);
  expect(stub.calls.map(offsetOf)).toEqual([0, 500]);
  expect(r).toMatchObject({ totalAvailable: 1000, truncated: false });
});

test("stops at the page limit and says the area was only partly covered", async () => {
  stub = stubRentcast((url) => page(homes(offsetOf(url), 500), 1800));
  const r = await getListings("buy", anArea(), {}, {}, 2);
  expect(stub.calls.length).toBe(2);
  expect(r).toMatchObject({ totalAvailable: 1800, truncated: true });
  expect(r.listings.length).toBe(1000);
});

test("once the first page gives the total, the other pages are fetched at the same time", async () => {
  let inFlight = 0, most = 0;
  stub = stubRentcast(async (url) => {
    inFlight++; most = Math.max(most, inFlight);
    if (offsetOf(url) > 0) await Bun.sleep(5);
    inFlight--;
    return page(homes(offsetOf(url), 500), 2000);
  });
  const r = await getListings("buy", anArea(), {}, {}, 4);
  expect(stub.calls.map(offsetOf).sort((a, b) => a - b)).toEqual([0, 500, 1000, 1500]);
  expect(most).toBe(3);
  expect(r.listings.length).toBe(2000);
});

test("a listings page RentCast takes too long to answer is a timeout the model can explain, not a generic failure", async () => {
  stub = stubRentcast(() => { throw new DOMException("The operation timed out.", "TimeoutError"); });
  const err = await getListings("buy", anArea(), {}).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(RentCastError);
  expect((err as RentCastError).status).toBe(504);
  expect(errorResult(err, { intent: "buy" }).error).toStartWith("The listings provider took too long to answer for an area this size.");
});

test("a short first page is the whole answer, even without a total", async () => {
  stub = stubRentcast(() => page(homes(0, 3)));
  const r = await getListings("buy", anArea(), {}, {}, 4);
  expect(stub.calls.length).toBe(1);
  expect(r).toMatchObject({ totalAvailable: 3, truncated: false });
});

test("a listing repeated across pages appears once; one without coordinates can't be checked and is left out", async () => {
  // The second page starts with the last home of the first, as happens when listings shift between requests.
  stub = stubRentcast((url) => offsetOf(url) === 0
    ? page(homes(0, 500), 502)
    : page([home(499), home(500), home(501, { latitude: undefined })], 502));
  const r = await getListings("buy", anArea(), {}, {}, 4);
  expect(r.listings.length).toBe(501);
  expect(new Set(r.listings.map((l) => l.id)).size).toBe(501);
  expect(r.listings.some((l) => l.id === "501-Test-St")).toBe(false);
});

test("a RentCast error surfaces with its status and nothing is cached", async () => {
  let fail = true;
  stub = stubRentcast(() => (fail ? new Response('{"message":"Invalid API key"}', { status: 401 }) : page([home(1)])));
  const area = anArea();
  const err = await getListings("buy", area, {}).catch((e) => e);
  expect(err).toBeInstanceOf(RentCastError);
  expect(err).toMatchObject({ status: 401, message: expect.stringContaining("Invalid API key") });
  fail = false;
  expect((await getListings("buy", area, {})).listings.length).toBe(1);
  expect(stub.calls.length).toBe(2);
});

test("a response that isn't a list of listings is an error, not an empty area", async () => {
  stub = stubRentcast(() => new Response('{"error":"maintenance"}'));
  expect(getListings("buy", anArea(), {})).rejects.toThrow("unexpected response");
});

test("listings are fetched again after a day; if RentCast is down then, yesterday's are served", async () => {
  let up = true;
  stub = stubRentcast(() => (up ? page([home(1)]) : new Response("down", { status: 503 })));
  const area = anArea();
  const t0 = Date.now();
  const first = await getListings("buy", area, {});

  setSystemTime(new Date(t0 + DAY - 60_000));
  await getListings("buy", area, {});
  expect(stub.calls.length).toBe(1);

  setSystemTime(new Date(t0 + DAY + 60_000));
  up = false;
  const stale = await getListings("buy", area, {});
  expect(stub.calls.length).toBe(2);
  expect(stale.listings).toEqual(first.listings);
  // The age is visible to the caller, which tells the user how old the listings are.
  expect(stale.fetchedAt).toBe(first.fetchedAt);
});
