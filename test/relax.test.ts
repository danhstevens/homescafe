import { expect, test } from "bun:test";
import { evaluate, type ComputedReceipts, type Receipt } from "../src/engine/evaluate.ts";
import { normalizeLedger } from "../src/engine/ledger.ts";
import { narrowings, relabel, relaxations } from "../src/engine/relax.ts";
import { buildResult } from "../src/search.ts";
import type { Listing } from "../src/data/rentcast.ts";
import { LISTINGS } from "./fixtures.ts";

const ledger = normalizeLedger([
  { label: "3+ beds", tier: "listed", mode: "filter", check: { kind: "field", field: "bedrooms", op: ">=", value: 3 } },
  { label: "Under $750K", tier: "listed", mode: "filter", check: { kind: "field", field: "price", op: "<=", value: 750000 } },
  { label: "Under 30 min to downtown", tier: "computed", mode: "filter", check: { kind: "commute", to: "Union Station, Denver, CO", maxMinutes: 30, mode: "drive", rushHour: false } },
]);

// Hand-made commute receipts: a 20 min, b 22 min, c 25 min, d 36 min.
const minutes: Record<string, number> = { a: 20, b: 22, c: 25, d: 36 };
const computed: ComputedReceipts = new Map([[
  "under-30-min-to-downtown",
  new Map(Object.entries(minutes).map(([id, m]) => [id, { criterionId: "under-30-min-to-downtown", status: m <= 30 ? "met" : "missed", evidence: `${m} min`, value: m } as const])),
]]);

test("relaxation counts are homes that miss only that filter", () => {
  const rows = evaluate(LISTINGS, ledger, "buy", { computed });
  // a matches; b is $768K (misses budget only); c has 2 beds (misses beds only); d is 36 min (misses commute only).
  expect(rows.filter((r) => r.misses.length === 0).map((r) => r.listing.id)).toEqual(["a"]);
  const relax = relaxations(rows, ledger, "buy", new Set());
  const byLabel = Object.fromEntries(relax.map((r) => [r.label, r.adds]));
  expect(byLabel["Raise budget to $825K"]).toBe(1);
  expect(byLabel["2+ beds instead of 3+"]).toBe(1);
  expect(byLabel["Up to 40 min drive"]).toBe(1);
});

test("near misses carry the one filter they miss, in words", () => {
  const rows = evaluate(LISTINGS, ledger, "buy", { computed });
  const r = buildResult(rows, ledger, "buy", "Test", { listingsFetchedAt: 0, truncated: false, totalAvailable: 4 });
  const gaps = Object.fromEntries(r.nearMisses.map((h) => [h.id, h.nearMiss!.gap]));
  expect(gaps).toEqual({ b: "$18K over budget", c: "1 bed short", d: "6 min over" });
});

test("relabel rewrites the number in the user's own words", () => {
  const [beds, price, commute] = ledger;
  expect(relabel(price!, { kind: "field", field: "price", op: "<=", value: 825000 }, "buy")).toBe("Under $825K");
  expect(relabel(beds!, { kind: "field", field: "bedrooms", op: ">=", value: 2 }, "buy")).toBe("2+ beds");
  expect(relabel(commute!, { ...commute!.check, maxMinutes: 40 } as never, "buy")).toBe("Under 40 min to downtown");
  const near = normalizeLedger([{ label: "Near a trailhead", tier: "computed", mode: "preference", check: { kind: "near", place: "trailhead", withinMiles: 1 } }])[0]!;
  expect(relabel(near, { kind: "near", place: "trailhead", withinMiles: 2 }, "buy")).toBe("Near a trailhead (up to 2 mi)");
});

test("a home with no data for a computed filter is unknown, not excluded", () => {
  const rows = evaluate(LISTINGS, ledger, "buy", { pending: new Map([["under-30-min-to-downtown", "Still loading routing"]]) });
  const a = rows.find((r) => r.listing.id === "a")!;
  expect(a.misses).toEqual([]);
  expect(a.receipts[2]).toMatchObject({ status: "unknown", evidence: "Still loading routing" });
});

// --- narrowing: the mirror of a relaxation, for when plenty of homes fit ---

const wide = normalizeLedger([
  { label: "Under 30 min to downtown", tier: "computed", mode: "filter", check: { kind: "commute", to: "Union Station, Denver, CO", maxMinutes: 30, mode: "drive", rushHour: false } },
  { label: "Near a park", tier: "computed", mode: "preference", weight: 2, check: { kind: "near", place: "park", withinMiles: 1 } },
  { label: "Near a trailhead", tier: "computed", mode: "preference", weight: 4, check: { kind: "near", place: "trailhead", withinMiles: 1 } },
  { label: "Garage", tier: "listed", mode: "preference", weight: 5, check: { kind: "record", feature: "garage" } },
  { label: "Good light", tier: "judged", mode: "preference", check: { kind: "other" } },
]);
const [DRIVE, PARK, TRAIL] = wide.map((c) => c.id) as [string, string, string];
const ten: Listing[] = Array.from({ length: 10 }, (_, i) => ({ id: `h${i}`, formattedAddress: `${i} Test St`, latitude: 39.7, longitude: -105, bedrooms: 3, price: 500_000 }));
/** Receipts for one criterion: `met(i)` decides each home; homes where it returns undefined get no receipt (unknown). */
const check = (id: string, met: (i: number) => boolean | undefined): [string, Map<string, Receipt>] =>
  [id, new Map(ten.flatMap((h, i): [string, Receipt][] => { const m = met(i); return m == null ? [] : [[h.id, { criterionId: id, status: m ? "met" : "missed", evidence: "" }]]; }))];

test("narrowing counts are homes that meet every must-have and that nice-to-have too", () => {
  // All ten make the commute. Six are near a park, three near a trailhead.
  const rows = evaluate(ten, wide, "buy", { computed: new Map([check(DRIVE, () => true), check(PARK, (i) => i < 6), check(TRAIL, (i) => i < 3)]) });
  // The trailhead carries more weight, so it's offered first. Garage isn't offered: no home's record has been looked up.
  expect(narrowings(rows, wide)).toEqual([
    { criterionId: TRAIL, label: 'Make "Near a trailhead" a must-have', keeps: 3, of: 10 },
    { criterionId: PARK, label: 'Make "Near a park" a must-have', keeps: 6, of: 10 },
  ]);
});

test("a nice-to-have that keeps every home, keeps none, or can't be judged is not offered", () => {
  const rows = evaluate(ten, wide, "buy", { computed: new Map([check(DRIVE, () => true), check(PARK, () => true), check(TRAIL, () => false)]) });
  expect(narrowings(rows, wide)).toEqual([]);
});

test("the count is of confirmed homes, so it's the headline number after one tap", () => {
  // h8 and h9 have no commute receipt: they pass what's known but aren't confirmed, and don't count either way.
  const computed = new Map([check(DRIVE, (i) => (i < 8 ? true : undefined)), check(PARK, (i) => i % 2 === 0), check(TRAIL, () => true)]);
  const rows = evaluate(ten, wide, "buy", { computed });
  expect(narrowings(rows, wide)).toEqual([{ criterionId: PARK, label: 'Make "Near a park" a must-have', keeps: 4, of: 8 }]);

  const after = wide.map((c) => (c.id === PARK ? { ...c, mode: "filter" as const } : c));
  const confirmed = evaluate(ten, after, "buy", { computed }).filter((e) => e.misses.length === 0 && e.unverified.length === 0);
  expect(confirmed.length).toBe(4);
});
