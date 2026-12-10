import { expect, test } from "bun:test";
import { evaluate, type ComputedReceipts, type Receipt } from "../src/engine/evaluate.ts";
import { normalizeLedger } from "../src/engine/ledger.ts";
import { order, orderLabel, resolveOrder } from "../src/engine/order.ts";
import { recordToHome } from "../src/data/properties.ts";
import type { Listing } from "../src/data/rentcast.ts";
import { buildResult, SCARCE_BELOW } from "../src/search.ts";
import { summarize } from "../src/summary.ts";

const ledger = normalizeLedger([
  { label: "Under $600K", tier: "listed", mode: "filter", check: { kind: "field", field: "price", op: "<=", value: 600_000 } },
  { label: "Under 30 min to work", tier: "computed", mode: "filter", check: { kind: "commute", to: "Union Station, Denver, CO", maxMinutes: 30, mode: "drive", rushHour: false } },
  { label: "Near a park", tier: "computed", mode: "preference", check: { kind: "near", place: "park", withinMiles: 1 } },
]);
const [, WORK, PARK] = ledger.map((c) => c.id) as [string, string, string];

const home = (id: string, extra: Partial<Listing> = {}): Listing => ({
  id, formattedAddress: `${id} Test St, Denver, CO 80202`, addressLine1: `${id} Test St`, city: "Denver", state: "CO", zipCode: "80202",
  latitude: 39.7, longitude: -105, bedrooms: 3, bathrooms: 2, price: 500_000, squareFootage: 1_500, propertyType: "Single Family", daysOnMarket: 30, ...extra,
});
/** Commute minutes and park miles per home; a home left out of either has no receipt, so that check is unknown. */
const receipts = (criterionId: string, values: Record<string, number>, limit: number, unit: string) =>
  new Map(Object.entries(values).map(([id, value]): [string, Receipt] => [id, { criterionId, status: value <= limit ? "met" : "missed", evidence: `${value} ${unit}`, value }]));
const computed = (mins: Record<string, number>, miles: Record<string, number> = {}): ComputedReceipts =>
  new Map([[WORK, receipts(WORK, mins, 30, "min drive")], [PARK, receipts(PARK, miles, 1, "mi")]]);
const ids = (rows: { listing: Listing }[]) => rows.map((e) => e.listing.id);
const source = { listingsFetchedAt: 0, truncated: false, totalAvailable: 40 };

test("price sorts by asking price in either direction, and homes with no price come last", () => {
  const homes = [home("a", { price: 520_000 }), home("b", { price: 410_000 }), home("c", { price: undefined }), home("d", { price: 590_000 })];
  // No budget must-have here: with one, a home with no price would already sort last as unverified.
  const noBudget = ledger.slice(1);
  const rows = evaluate(homes, noBudget, "buy", { computed: computed({ a: 10, b: 10, c: 10, d: 10 }) });
  expect(ids(order(rows, { sort: "price_low" }))).toEqual(["b", "a", "d", "c"]);
  expect(ids(order(rows, { sort: "price_high" }))).toEqual(["d", "a", "b", "c"]);
});

test("a home confirmed on every must-have stays ahead of a cheaper one that couldn't be verified", () => {
  const homes = [home("sure", { price: 550_000 }), home("maybe", { price: 300_000 })];
  // No commute receipt for "maybe": its must-have is unknown, which is not a pass.
  const rows = evaluate(homes, ledger, "buy", { computed: computed({ sure: 20 }) });
  expect(ids(order(rows, { sort: "price_low" }))).toEqual(["sure", "maybe"]);
});

test("newest is fewest days on market; largest skips sizes no home plausibly has", () => {
  const homes = [
    home("old", { daysOnMarket: 90, squareFootage: 2_400 }),
    home("new", { daysOnMarket: 2, squareFootage: 1_100 }),
    home("odd", { daysOnMarket: 40, squareFootage: 48_000, propertyType: "Condo", bedrooms: 2 }),
  ];
  const rows = evaluate(homes, ledger, "buy", { computed: computed({ old: 10, new: 10, odd: 10 }) });
  expect(ids(order(rows, { sort: "newest" }))).toEqual(["new", "odd", "old"]);
  expect(ids(order(rows, { sort: "largest" }))).toEqual(["old", "new", "odd"]);
});

test("closest sorts by the measured minutes or miles of one criterion, and unknowns come last", () => {
  const homes = [home("a"), home("b"), home("c")];
  const rows = evaluate(homes, ledger, "buy", { computed: computed({ a: 25, b: 8, c: 15 }, { a: 0.2, c: 0.9 }) });
  expect(ids(order(rows, { sort: "closest", criterionId: WORK }))).toEqual(["b", "c", "a"]);
  expect(ids(order(rows, { sort: "closest", criterionId: PARK }))).toEqual(["a", "c", "b"]);
});

test("closest defaults to the first commute, takes a named criterion, and is best fit when nothing is measurable", () => {
  expect(resolveOrder("closest", undefined, ledger)).toEqual({ sort: "closest", criterionId: WORK });
  expect(resolveOrder("closest", PARK, ledger)).toEqual({ sort: "closest", criterionId: PARK });
  expect(resolveOrder("closest", "not-a-criterion", ledger)).toEqual({ sort: "closest", criterionId: WORK });
  expect(resolveOrder("closest", undefined, ledger.slice(0, 1))).toEqual({ sort: "fit" });
  expect(resolveOrder(undefined, undefined, ledger)).toEqual({ sort: "fit" });
  expect(orderLabel({ sort: "closest", criterionId: PARK }, ledger)).toBe('closest first for "Near a park"');
});

test("a sorted search lists results in that order and tells the model so", () => {
  const homes = [home("a", { price: 520_000 }), home("b", { price: 410_000 }), home("c", { price: 590_000 })];
  // By fit, c leads (it's the only one near a park); by price, b does.
  const rows = evaluate(homes, ledger, "buy", { computed: computed({ a: 10, b: 10, c: 10 }, { a: 3, b: 3, c: 0.3 }) });
  expect(buildResult(rows, ledger, "buy", "in Denver, CO", source).results.map((h) => h.id)).toEqual(["c", "a", "b"]);

  const r = buildResult(rows, ledger, "buy", "in Denver, CO", source, new Set(), undefined, { sort: "price_low" });
  expect(r.results.map((h) => h.id)).toEqual(["b", "a", "c"]);
  expect(r.sort).toEqual({ sort: "price_low", label: "price, lowest first" });
  expect(summarize(r)).toContain("Top 3 matches sorted by price, lowest first");
  expect(summarize(buildResult(rows, ledger, "buy", "in Denver, CO", source))).toContain("Top 3 matches by fit");
});

test("homes that aren't listed sort by their estimate, and ones without an estimate come last", () => {
  const off = (id: string, value?: number) => {
    const h = recordToHome({ id, formattedAddress: `${id} Quiet Ln, Denver, CO 80202`, latitude: 39.7, longitude: -105, bedrooms: 3 });
    if (value) h.estimate = { value };
    return h;
  };
  const homes = [off("o1", 580_000), off("o2"), off("o3", 450_000)];
  const noBudget = ledger.slice(1);
  const rows = evaluate(homes, noBudget, "buy", { computed: computed({ o1: 10, o2: 10, o3: 10 }) });
  const r = buildResult(rows, noBudget, "buy", "in Denver, CO", { ...source, offMarket: { count: 3, totalAvailable: 3, truncated: false } }, new Set(), undefined, { sort: "price_low" });
  expect(r.offMarket.map((h) => h.id)).toEqual(["o3", "o1", "o2"]);
});

/** `fit` homes that pass everything, plus `over` homes that miss only the budget. */
function search(fit: number, over: number) {
  const homes = [
    ...Array.from({ length: fit }, (_, i) => home(`f${i}`, { price: 400_000 + i * 1_000 })),
    ...Array.from({ length: over }, (_, i) => home(`x${i}`, { price: 640_000 + i * 1_000 })),
  ];
  // Every third home is near a park.
  const parks = Object.fromEntries(homes.map((h, i) => [h.id, i % 3 === 0 ? 0.4 : 2.5]));
  const rows = evaluate(homes, ledger, "buy", { computed: computed(Object.fromEntries(homes.map((h) => [h.id, 15])), parks) });
  return buildResult(rows, ledger, "buy", "in Denver, CO", source);
}

test("with a short list, relaxations show what would open it up", () => {
  const r = search(SCARCE_BELOW - 1, 5);
  expect(r.relaxations.map((x) => x.label)).toContain("Raise budget to $675K");
  expect(r.narrowings).toEqual([]);
  expect(summarize(r)).toContain("What would open this up");
  expect(summarize(r)).toContain("the most useful trade-off with its count");
});

test("homes that couldn't be verified don't make a short list long: relaxations still show", () => {
  // Three confirmed, a dozen whose commute couldn't be checked, five over budget.
  const homes = [
    ...Array.from({ length: 3 }, (_, i) => home(`f${i}`, { price: 400_000 + i * 1_000 })),
    ...Array.from({ length: SCARCE_BELOW }, (_, i) => home(`u${i}`, { price: 450_000 + i * 1_000 })),
    ...Array.from({ length: 5 }, (_, i) => home(`x${i}`, { price: 640_000 + i * 1_000 })),
  ];
  const known = homes.filter((h) => !h.id.startsWith("u"));
  const rows = evaluate(homes, ledger, "buy", { computed: computed(Object.fromEntries(known.map((h) => [h.id, 15]))) });
  const r = buildResult(rows, ledger, "buy", "in Denver, CO", source);
  expect(r.totals).toMatchObject({ matches: 3 + SCARCE_BELOW, confirmed: 3 });
  expect(r.relaxations.map((x) => x.label)).toContain("Raise budget to $675K");
  expect(r.narrowings).toEqual([]);
});

test("a relaxation counts what the headline would gain, and the homes it would add that aren't verified yet apart", () => {
  // Three fit; six are over budget, and four of those haven't had their commute checked.
  const homes = [
    ...Array.from({ length: 3 }, (_, i) => home(`f${i}`, { price: 400_000 + i * 1_000 })),
    ...Array.from({ length: 6 }, (_, i) => home(`x${i}`, { price: 640_000 + i * 1_000 })),
  ];
  const known = homes.filter((h) => !["x2", "x3", "x4", "x5"].includes(h.id));
  const rows = evaluate(homes, ledger, "buy", { computed: computed(Object.fromEntries(known.map((h) => [h.id, 15]))) });
  const r = buildResult(rows, ledger, "buy", "in Denver, CO", source);
  expect(r.relaxations.find((x) => x.label === "Raise budget to $675K")).toMatchObject({ adds: 2, unverified: 4 });
  expect(summarize(r)).toContain("- Raise budget to $675K: +2 homes confirmed, plus 4 not yet verified on another must-have");
});

test("a short list with nothing to loosen is never called plenty, and isn't told to narrow", () => {
  const r = search(3, 0);
  expect(r.relaxations).toEqual([]);
  expect(r.narrowings).toEqual([]);
  const text = summarize(r);
  expect(text).not.toContain("Plenty of homes fit");
  expect(text).not.toContain("What would narrow this down");
  expect(text).not.toContain("For a shorter list");
});

test("with plenty of matches, the suggestions narrow instead of loosen; near misses are still listed", () => {
  const r = search(SCARCE_BELOW, 5);
  expect(r.relaxations).toEqual([]);
  expect(r.narrowings).toEqual([{ criterionId: PARK, label: 'Make "Near a park" a must-have', keeps: 4, of: SCARCE_BELOW }]);
  expect(r.nearMisses.length).toBe(5);
  const text = summarize(r);
  expect(text).not.toContain("What would open this up");
  expect(text).toContain("don't suggest loosening anything");
  expect(text).toContain(`- Make "Near a park" a must-have: 4 of ${SCARCE_BELOW} still fit`);
  expect(text).toContain("the most useful way to narrow the list, with its count");
});

test("scarce means few places to look at: many units in one building is still a short list", () => {
  const units = Array.from({ length: 20 }, (_, i) => home(`u${i}`, { addressLine1: "1801 Lavaca St", addressLine2: `Apt ${i}`, price: 450_000 }));
  const over = home("x", { price: 640_000 });
  const homes = [...units, over];
  const rows = evaluate(homes, ledger, "buy", { computed: computed(Object.fromEntries(homes.map((h) => [h.id, 15]))) });
  const r = buildResult(rows, ledger, "buy", "in Denver, CO", source);
  expect(r.totals.matches).toBe(20);
  expect(r.results.length).toBe(1);
  expect(r.relaxations.length).toBeGreaterThan(0);
});
