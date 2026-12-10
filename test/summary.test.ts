import { expect, test } from "bun:test";
import { evaluate, rank, type ComputedReceipts } from "../src/engine/evaluate.ts";
import { normalizeLedger } from "../src/engine/ledger.ts";
import { recordToHome } from "../src/data/properties.ts";
import type { Listing } from "../src/data/rentcast.ts";
import { buildResult } from "../src/search.ts";
import { summarize } from "../src/summary.ts";

const ledger = normalizeLedger([
  { label: "Under 30 min to downtown", tier: "computed", mode: "filter", check: { kind: "commute", to: "Union Station, Denver, CO", maxMinutes: 30, mode: "drive", rushHour: false } },
  { label: "Garage", tier: "listed", mode: "preference", check: { kind: "record", feature: "garage" } },
]);
const COMMUTE = "under-30-min-to-downtown";

const home = (i: number, extra: Partial<Listing> = {}): Listing => ({
  id: `h${i}`, formattedAddress: `${i} Test St, Denver, CO 80202`, addressLine1: `${i} Test St`, city: "Denver", state: "CO",
  latitude: 39.7, longitude: -105, bedrooms: 3, bathrooms: 2, price: 500_000 + i * 1_000, squareFootage: 1_500 + i * 10,
  propertyType: "Single Family", daysOnMarket: i, ...extra,
});
const commute = (mins: Record<string, number>): ComputedReceipts => new Map([[COMMUTE, new Map(Object.entries(mins).map(([id, m]) =>
  [id, { criterionId: COMMUTE, status: m <= 30 ? "met" : "missed", evidence: `${m} min drive`, value: m } as const]))]]);
const source = { listingsFetchedAt: 0, truncated: false, totalAvailable: 30 };

test("superlatives come from every match, not just the top of the list", () => {
  // 30 matches. The 20 with a garage outrank the rest, but the shortest commute (h29, 2 min) has none,
  // so it ranks far below the top 10. "Which has the shortest commute?" must still find it.
  const homes = Array.from({ length: 30 }, (_, i) => home(i));
  const mins = Object.fromEntries(homes.map((h, i) => [h.id, i === 29 ? 2 : 20 + (i % 10)]));
  const records = new Map(homes.map((h, i) => [h.id, { id: h.id, formattedAddress: h.formattedAddress, features: { garage: i < 20 } }]));
  const rows = evaluate(homes, ledger, "buy", { computed: commute(mins), records });
  const r = buildResult(rows, ledger, "buy", "in Denver, CO", source);

  expect(r.results.slice(0, 10).map((h) => h.id)).not.toContain("h29");
  const shortest = r.extremes.find((x) => x.label.startsWith("Shortest"))!;
  expect(shortest.homes[0]!.id).toBe("h29");
  expect(summarize(r)).toContain("Best across ALL 30 matches");
  expect(summarize(r)).toMatch(/Shortest\/closest for "Under 30 min to downtown": 29 Test St \(id h29\) 2 min drive/);
});

test("largest skips sizes no unit plausibly has", () => {
  // Unit listings sometimes carry the whole building's square footage.
  const homes = [home(1), home(2, { propertyType: "Condo", bedrooms: 2, squareFootage: 48_000 }), home(3, { squareFootage: 3_200, bedrooms: 4 })];
  const rows = evaluate(homes, ledger, "buy", { computed: commute({ h1: 10, h2: 10, h3: 10 }) });
  const largest = buildResult(rows, ledger, "buy", "in Denver, CO", source).extremes.find((x) => x.label === "Largest")!;
  expect(largest.homes.map((h) => h.id)).toEqual(["h3", "h1"]);
});

test("an unlisted home's estimate is never presented as an asking price", () => {
  const off = recordToHome({ id: "o1", formattedAddress: "9 Quiet Ln, Denver, CO 80202", latitude: 39.7, longitude: -105, bedrooms: 3 });
  off.estimate = { value: 640_000, low: 600_000, high: 690_000 };
  const rows = evaluate([home(1), off], ledger, "buy", { computed: commute({ h1: 12, o1: 15 }) });
  const r = buildResult(rows, ledger, "buy", "in Denver, CO", { ...source, offMarket: { count: 1, totalAvailable: 1, truncated: false } });

  expect(r.results.map((h) => h.id)).toEqual(["h1"]); // unlisted homes don't compete with listings
  expect(r.offMarket.map((h) => h.id)).toEqual(["o1"]);
  const text = summarize(r);
  expect(text).toContain("NOT ON THE MARKET, est. $640,000 (automated estimate)");
  expect(text).toContain("an estimate is never an asking price");
});

test("when none of the records that could be fetched lie inside a big area, homes not on the market are 'couldn't check', never 'none fit'", () => {
  const rows = evaluate([home(1)], ledger, "buy", { computed: commute({ h1: 12 }) });
  const unreached = buildResult(rows, ledger, "buy", "in Cupertino Union School District", { ...source, offMarket: { count: 0, totalAvailable: 94_864, truncated: true, fetched: 1_000 } });
  const text = summarize(unreached);
  expect(text).toContain("Homes NOT ON THE MARKET couldn't be checked here");
  expect(text).toContain("Don't say none fit");
  expect(text).not.toContain("0 of 0 homes NOT ON THE MARKET");
  expect(text).not.toContain("Coverage: only part of the 94864 homes on record");

  // An area that fits in what could be fetched, with nothing passing, is still an honest "none fit".
  const small = summarize(buildResult(rows, ledger, "buy", "in 80202", { ...source, offMarket: { count: 0, totalAvailable: 0, truncated: false } }));
  expect(small).toContain("Also 0 of 0 homes NOT ON THE MARKET");
});

test("at equal fit, the home with more room under the limit ranks first", () => {
  const homes = [home(1), home(2)];
  const rows = evaluate(homes, ledger, "buy", { computed: commute({ h1: 28, h2: 12 }) });
  expect(rank(rows).map((e) => e.listing.id)).toEqual(["h2", "h1"]);
});

test("the reply tells the model the widget already shows the results", () => {
  const rows = evaluate([home(1)], ledger, "buy", { computed: commute({ h1: 12 }) });
  const text = summarize(buildResult(rows, ledger, "buy", "in Denver, CO", source));
  expect(text).toContain("already sees the HomesCafe widget");
  expect(text).toContain("Don't rebuild the results");
});

test("units in one building share one card instead of filling the list", () => {
  const units = [4, 5, 6, 7, 8].map((i) => home(i, { addressLine1: "1801 Lavaca St", addressLine2: `Apt ${i}K`, zipCode: "78701", formattedAddress: `1801 Lavaca St, Apt ${i}K, Austin, TX 78701` }));
  const houses = [1, 2, 3].map((i) => home(i, { zipCode: "78701" }));
  const homes = [...units, ...houses];
  const rows = evaluate(homes, ledger, "buy", { computed: commute(Object.fromEntries(homes.map((h) => [h.id, 10]))) });
  const r = buildResult(rows, ledger, "buy", "Austin, TX", source);

  expect(r.totals.matches).toBe(8); // counts are still homes
  expect(r.results.length).toBe(4); // but the list shows one card per building
  const building = r.results.find((h) => h.units)!;
  expect(building.building).toBe("1801 Lavaca St");
  expect(building.units!.map((u) => u.unit).sort()).toEqual(["Apt 4K", "Apt 5K", "Apt 6K", "Apt 7K", "Apt 8K"]);
  expect(summarize(r)).toContain("ONE BUILDING, 5 units in this group");
});

test("best-across-all answers list one unit per building", () => {
  const units = [1, 2, 3].map((u) => home(100 + u, { addressLine1: "222 West Ave", addressLine2: `Unit ${u}`, zipCode: "78701", price: 300_000 + u }));
  const rows = evaluate([...units, home(1), home(2)], ledger, "buy", { computed: commute({ h101: 10, h102: 10, h103: 10, h1: 12, h2: 14 }) });
  const r = buildResult(rows, ledger, "buy", "in Denver, CO", source);
  const cheapest = r.extremes.find((x) => x.label === "Lowest price")!;
  expect(cheapest.homes.map((h) => h.id)).toEqual(["h101", "h1", "h2"]);
});

test("a named place whose surroundings couldn't all be fetched says homes in it may be missing", () => {
  const rows = evaluate([home(1), home(2)], ledger, "buy", { computed: commute({ h1: 10, h2: 12 }) });
  const capped = { listingsFetchedAt: 0, truncated: true, totalAvailable: 2_400, fetchedAround: 2_000 };
  const text = summarize(buildResult(rows, ledger, "buy", "in Capitol Hill, Denver, CO", capped));
  expect(text).toContain("active for-sale listings in Capitol Hill, Denver, CO are CONFIRMED");
  // 2 homes are in the neighborhood; "checked 2 of 2,400" would misdescribe what was capped.
  expect(text).toContain("Coverage: only 2000 of the 2400 active listings around this place could be fetched, so some homes in it may be missing.");
  expect(text).not.toContain("Coverage: checked");

  const whole = summarize(buildResult(rows, ledger, "buy", "in Denver, CO", { ...capped, fetchedAround: undefined }));
  expect(whole).toContain("Coverage: checked 2 of 2400 active listings in this area.");
});

test("at equal fit, a home ranks ahead of bare land", () => {
  const prefs = normalizeLedger([{ label: "Garage", tier: "listed", mode: "preference", check: { kind: "record", feature: "garage" } }]);
  // The land is newer on the market, which would otherwise put it first.
  const rows = evaluate([home(9), home(1, { propertyType: "Land", bedrooms: undefined, bathrooms: undefined, squareFootage: undefined })], prefs, "buy", {});
  expect(rank(rows).map((e) => e.listing.id)).toEqual(["h9", "h1"]);
});

test("with no must-haves, the count is every home in the area, not a number that met nothing", () => {
  const prefs = normalizeLedger([{ label: "Garage", tier: "listed", mode: "preference", check: { kind: "record", feature: "garage" } }]);
  const text = summarize(buildResult(evaluate([home(1), home(2)], prefs, "buy", {}), prefs, "buy", "within 0.5 mi of Sloan's Lake", source));
  expect(text).toContain("2 active for-sale listings within 0.5 mi of Sloan's Lake. The user gave no must-haves");
  expect(text).not.toContain("CONFIRMED on every must-have");
});
