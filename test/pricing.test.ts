import { expect, test } from "bun:test";
import { evaluate } from "../src/engine/evaluate.ts";
import { normalizeLedger } from "../src/engine/ledger.ts";
import { priceContexts, priceContextText } from "../src/engine/pricing.ts";
import type { Listing } from "../src/data/rentcast.ts";
import { buildResult } from "../src/search.ts";
import { summarize } from "../src/summary.ts";

const NOW = Date.parse("2026-12-08T00:00:00Z");
// 10 three-bed houses at $300-$345/sqft (median $322.50), 30 days on market each.
const house = (i: number, extra: Partial<Listing> = {}): Listing => ({
  id: `h${i}`, formattedAddress: `${i} Oak St, Austin, TX 78704`, addressLine1: `${i} Oak St`, city: "Austin", state: "TX",
  latitude: 30.25, longitude: -97.75, bedrooms: 3, bathrooms: 2, squareFootage: 2_000, price: (300 + i * 5) * 2_000,
  propertyType: "Single Family", daysOnMarket: 30, ...extra,
});
const houses = Array.from({ length: 10 }, (_, i) => house(i));

test("compares $/sqft with the median for the same type and bedrooms", () => {
  const cheap = house(99, { price: 258_000 * 2 }); // $258/sqft, 20% below $322.50
  const pc = priceContexts([...houses, cheap], "buy", false, NOW).get("h99")!;
  expect(pc.ppsf).toBe(258);
  expect(pc.peer).toBe("3-bed houses");
  expect(pc.comps).toBe(11);
  expect(pc.pctVsMedian).toBe(-19); // median of 11 is $320
  expect(priceContextText(pc, "buy")).toBe("$258/sqft, 19% below the median ($320/sqft) for 3-bed houses listed now (11 listings); 30 days on market (typical: 30)");
});

test("falls back to the property type when too few share the bedroom count, and skips implausible sizes", () => {
  const five = house(50, { bedrooms: 5, squareFootage: 3_000, price: 330 * 3_000 });
  const building = house(51, { propertyType: "Condo", squareFootage: 48_000 }); // a building's size on a unit listing
  const pc = priceContexts([...houses, five, building], "buy", false, NOW);
  expect(pc.get("h50")!.peer).toBe("houses");
  expect(pc.get("h51")!.ppsf).toBeUndefined();
  expect(pc.get("h51")!.pctVsMedian).toBeUndefined();
});

test("no comparison with fewer than 8 similar listings", () => {
  const pc = priceContexts(houses.slice(0, 5), "buy", false, NOW).get("h0")!;
  expect(pc.ppsf).toBe(300);
  expect(pc.pctVsMedian).toBeUndefined();
  expect(pc.medianDays).toBeUndefined();
});

test("an earlier listing at a different price is reported; the current listing period is not", () => {
  const relisted = house(7, {
    price: 505_000, listedDate: "2026-11-20T00:00:00.000Z",
    history: {
      "2026-02-05": { event: "Sale Listing", price: 515_000, listedDate: "2026-02-05T00:00:00.000Z", removedDate: "2026-05-27T00:00:00.000Z", daysOnMarket: 111 },
      "2026-11-20": { event: "Sale Listing", price: 505_000, listedDate: "2026-11-20T00:00:00.000Z", removedDate: null, daysOnMarket: 18 },
    },
  });
  const pc = priceContexts([...houses, relisted], "buy", false, NOW).get("h7")!;
  expect(pc.previous).toEqual({ price: 515_000, date: "2026-02-05", days: 111 });
  expect(priceContextText(pc, "buy")).toContain("listed before at $515,000 (Feb 2026, 111 days)");

  const old = house(8, { history: { "2023-01-01": { price: 900_000, removedDate: "2023-03-01" } } });
  expect(priceContexts([old], "buy", false, NOW).get("h8")?.previous).toBeUndefined();
});

test("rent $/sqft keeps cents, and a fetch limited by price says peers are in that range", () => {
  const rentals = Array.from({ length: 9 }, (_, i) => house(i, { price: 2_000 + i * 100, squareFootage: 1_000, propertyType: "Apartment", bedrooms: 2 }));
  const pc = priceContexts(rentals, "rent", true, NOW).get("h0")!;
  expect(pc.ppsf).toBe(2);
  expect(pc.medianPpsf).toBe(2.4);
  expect(priceContextText(pc, "rent")).toStartWith("$2.00/sqft/mo, 17% below the median ($2.40/sqft/mo) for 2-bed condos and apartments in this price range (9 listings)");
});

test("search results carry price context, and the summary frames it as a comparison", () => {
  const ledger = normalizeLedger([{ label: "Under $700K", tier: "listed", mode: "filter", check: { kind: "field", field: "price", op: "<=", value: 700_000 } }]);
  const cheap = house(99, { price: 258_000 * 2 });
  const rows = evaluate([...houses, cheap], ledger, "buy");
  const r = buildResult(rows, ledger, "buy", "Austin, TX", { listingsFetchedAt: 0, truncated: false, totalAvailable: 11 }, new Set([ledger[0]!.id]));
  const card = r.results.find((h) => h.id === "h99")!;
  expect(card.priceContext?.pctVsMedian).toBe(-19);
  expect(card.priceContext?.priceBand).toBe(true);
  const best = r.extremes.find((x) => x.label.startsWith("Lowest $/sqft"))!;
  expect(best.homes[0]!.id).toBe("h99");
  const text = summarize(r);
  expect(text).toContain("99 Oak St (id h99) $258/sqft, 19% below the median ($320/sqft) for 3-bed houses in this price range");
  expect(text).toContain("price context: $300/sqft, 6% below the median");
  expect(text).toContain("it is not an appraisal");
});

test("prefers peers in the same ZIP when there are enough", () => {
  // 8 pricey houses in 78701 ($500/sqft) among the 10 citywide ($300-$345/sqft).
  const downtown = Array.from({ length: 8 }, (_, i) => house(20 + i, { zipCode: "78701", price: 500 * 2_000 }));
  const pc = priceContexts([...houses, ...downtown], "buy", false, NOW).get("h20")!;
  expect(pc.peer).toBe("3-bed houses in 78701");
  expect(pc.pctVsMedian).toBe(0);
});

test("a $/sqft far from the median is flagged as likely bad data and kept out of best-value answers", () => {
  const odd = house(98, { price: 100 * 2_000 }); // $100/sqft, 69% below
  const pc = priceContexts([...houses, odd], "buy", false, NOW).get("h98")!;
  expect(pc.suspect).toBe(true);
  expect(priceContextText(pc, "buy")).toContain("so far off that the listed size or price may be wrong");
  const ledger = normalizeLedger([{ label: "Under $700K", tier: "listed", mode: "filter", check: { kind: "field", field: "price", op: "<=", value: 700_000 } }]);
  const r = buildResult(evaluate([...houses, odd], ledger, "buy"), ledger, "buy", "Austin, TX", { listingsFetchedAt: 0, truncated: false, totalAvailable: 11 });
  expect(r.extremes.find((x) => x.label.startsWith("Lowest $/sqft"))!.homes[0]!.id).toBe("h0");
});
