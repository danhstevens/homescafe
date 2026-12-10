import { expect, test } from "bun:test";
import { evaluate, type ComputedReceipts, type Evaluated, type Receipt } from "../src/engine/evaluate.ts";
import { normalizeLedger, type CheckSpec } from "../src/engine/ledger.ts";
import { gapText, narrowings, relabel, relaxations } from "../src/engine/relax.ts";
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

// --- One natural step per kind of must-have -------------------------------------------

/** For a home that misses only this must-have with `value`: the step offered, the check it becomes, and how the miss reads. */
function loosen(check: CheckSpec, value: number, intent: "buy" | "rent" = "buy") {
  const [c] = normalizeLedger([{ label: "It", tier: "computed", mode: "filter", check }]);
  const row: Evaluated = {
    listing: { id: "h", formattedAddress: "h" }, receipts: [{ criterionId: c!.id, status: "missed", evidence: "", value }],
    misses: [c!.id], unverified: [], unchecked: [], score: 100, slack: 0, unknowns: 0,
  };
  const step = relaxations([row], [c!], intent, new Set()).find((r) => "check" in r.change);
  return [step?.label, step && "check" in step.change ? step.change.check : undefined, gapText(c!, row.receipts[0], intent)];
}
const field = (f: string, op: "<=" | ">=", value: number) => ({ kind: "field", field: f, op, value }) as CheckSpec;

/** [the must-have, what the home has, the step offered, the value it loosens to, how the near miss reads] */
const STEPS: [what: string, check: CheckSpec, has: number, step: string, becomes: object, gap: string | undefined, intent?: "rent"][] = [
  ["a budget", field("price", "<=", 750_000), 800_000, "Raise budget to $825K", { value: 825_000 }, "$50K over budget"],
  ["a budget that 10% doesn't land on a round number for", field("price", "<=", 610_000), 640_000, "Raise budget to $675K", { value: 675_000 }, "$30K over budget"],
  ["a rent limit", field("price", "<=", 2_500), 2_650, "Raise budget to $2,800/mo", { value: 2_800 }, "$150/mo over budget", "rent"],
  ["a minimum price", field("price", ">=", 500_000), 460_000, "Lower the minimum price to $450K", { value: 450_000 }, "$40K under minimum"],
  ["bedrooms", field("bedrooms", ">=", 4), 3, "3+ beds instead of 4+", { value: 3 }, "1 bed short"],
  ["bathrooms", field("bathrooms", ">=", 3), 2, "2+ baths instead of 3+", { value: 2 }, "1 bath short"],
  ["minimum size", field("squareFootage", ">=", 2_000), 1_850, "1,800+ sqft", { value: 1_800 }, "150 sqft short"],
  ["maximum size", field("squareFootage", "<=", 1_500), 1_600, "Up to 1,700 sqft", { value: 1_700 }, "100 sqft over"],
  ["lot size", field("lotSize", ">=", 8_000), 6_500, "Lot 6,000+ sqft", { value: 6_000 }, undefined],
  ["newer than", field("yearBuilt", ">=", 2000), 1995, "Built 1990 or later", { value: 1990 }, "built 5 years earlier"],
  ["older than", field("yearBuilt", "<=", 1940), 1941, "Built 1950 or earlier", { value: 1950 }, "built 1 year later"],
  ["no HOA", field("hoaFee", "<=", 0), 80, "HOA up to $100/mo", { value: 100 }, "HOA $80/mo over"],
  ["an HOA limit", field("hoaFee", "<=", 200), 260, "HOA up to $300/mo", { value: 300 }, "HOA $60/mo over"],
  ["newly listed", field("daysOnMarket", "<=", 7), 10, "Listed within 14 days", { value: 14 }, undefined],
  ["price per sqft", field("pricePerSqft", "<=", 300), 320, "Up to $330/sqft", { value: 330 }, undefined],
  ["a drive", { kind: "commute", to: "Work", maxMinutes: 30, mode: "drive", rushHour: false }, 36, "Up to 40 min drive", { maxMinutes: 40 }, "6 min over"],
  ["a bike ride", { kind: "commute", to: "Work", maxMinutes: 20, mode: "bike", rushHour: false }, 20.3, "Up to 30 min by bike", { maxMinutes: 30 }, "1 min over"],
  ["a walk", { kind: "commute", to: "Work", maxMinutes: 10, mode: "walk", rushHour: false }, 14, "Up to 20 min walk", { maxMinutes: 20 }, "4 min over"],
  ["a monthly payment", { kind: "payment", maxMonthly: 4_500 }, 4_720, "Payment up to $5,000/mo", { maxMonthly: 5_000 }, "$220/mo over"],
  ["near a kind of place", { kind: "near", place: "grocery", withinMiles: 0.5 }, 0.8, "Grocery store within 1 mi", { withinMiles: 1 }, "0.3 mi farther"],
  ["near a chain", { kind: "near", place: "grocery", withinMiles: 1, name: "Trader Joe's" }, 1.4, "Trader Joe's within 2 mi", { withinMiles: 2 }, "0.4 mi farther"],
  ["a chain just past the line", { kind: "near", place: "grocery", withinMiles: 1, name: "Trader Joe's" }, 1.03, "Trader Joe's within 2 mi", { withinMiles: 2 }, "150 ft farther"],
  ["near a named place", { kind: "distance", to: "Wash Park, Denver, CO", withinMiles: 2 }, 2.6, "Within 3 mi of Wash Park", { withinMiles: 3 }, "0.6 mi farther"],
  ["away from busy roads", { kind: "busyRoad", minFeet: 500 }, 310, "At least 250 ft from busy roads", { minFeet: 250 }, "190 ft closer to a busy road"],
  ["garage spaces", { kind: "record", feature: "garageSpaces", op: ">=", value: 3 }, 2, "2+ car garage", { value: 2 }, undefined],
  ["single-story", { kind: "record", feature: "stories", op: "<=", value: 1 }, 2, "Up to 2 stories", { value: 2 }, undefined],
];
for (const [what, check, has, step, becomes, gap, intent] of STEPS) {
  test(`loosening ${what}: "${step}"`, () => {
    const [label, next, said] = loosen(check, has, intent);
    expect(label).toBe(step);
    expect(next).toEqual({ ...check, ...becomes });
    expect(said).toBe(gap);
  });
}

/** Must-haves with no natural step: the only way to open the list up is to make them a nice-to-have. */
const NO_STEP: [what: string, check: CheckSpec, has: number][] = [
  ["an exact bedroom count", { kind: "field", field: "bedrooms", op: "=", value: 3 }, 4],
  ["studios and up", field("bedrooms", ">=", 0), 0],
  ["one bathroom", field("bathrooms", ">=", 1), 0],
  ["a maximum lot size", field("lotSize", "<=", 5_000), 6_000],
  ["a property type", { kind: "field", field: "propertyType", op: "in", value: ["Condo"] }, 0],
  ["a transit commute", { kind: "commute", to: "Work", maxMinutes: 30, mode: "transit", rushHour: false }, 45],
  ["a one-car garage", { kind: "record", feature: "garageSpaces", op: ">=", value: 1 }, 0],
  ["a flood zone", { kind: "flood", avoid: "high" }, 1],
];
for (const [what, check, has] of NO_STEP) {
  test(`${what} can't be loosened a step, only made a nice-to-have`, () => {
    expect(loosen(check, has)[0]).toBeUndefined();
    const [c] = normalizeLedger([{ label: "It", tier: "computed", mode: "filter", check }]);
    const row = { listing: { id: "h", formattedAddress: "h" }, receipts: [{ criterionId: c!.id, status: "missed", evidence: "" }], misses: [c!.id], unverified: [], unchecked: [], score: 100, slack: 0, unknowns: 0 } as Evaluated;
    expect(relaxations([row], [c!], "buy", new Set())).toEqual([{ criterionId: c!.id, label: 'Make "It" a nice-to-have', adds: 1, atLeast: undefined, change: { mode: "preference" } }]);
  });
}

test("a step that still wouldn't include a home isn't counted for it", () => {
  // $900K against a $750K budget: raising to $825K doesn't reach it, so only "nice-to-have" would.
  const [c] = normalizeLedger([{ label: "Under $750K", tier: "listed", mode: "filter", check: field("price", "<=", 750_000) }]);
  const row = (id: string, value: number) => ({ listing: { id, formattedAddress: id }, receipts: [{ criterionId: c!.id, status: "missed", evidence: "", value }], misses: [c!.id], unverified: [], unchecked: [], score: 100, slack: 0, unknowns: 0 }) as Evaluated;
  expect(relaxations([row("near", 800_000), row("far", 900_000)], [c!], "buy", new Set()).map((r) => [r.label, r.adds])).toEqual([
    ['Make "Under $750K" a nice-to-have', 2], ["Raise budget to $825K", 1],
  ]);
  // When the listings fetch was itself capped by the budget, more homes may exist than were counted.
  expect(relaxations([row("near", 800_000), row("far", 900_000)], [c!], "buy", new Set([c!.id])).find((r) => "mode" in r.change)!.atLeast).toBe(true);
});

test("a payment still missing its tax isn't counted toward a higher limit, and its near miss says 'at least'", () => {
  const [c] = normalizeLedger([{ label: "Under $4,500 a month", tier: "computed", mode: "filter", check: { kind: "payment", maxMonthly: 4_500 } }]);
  const row = (id: string, value: number, atLeast?: true) => ({ listing: { id, formattedAddress: id }, receipts: [{ criterionId: c!.id, status: "missed", evidence: "", value, atLeast }], misses: [c!.id], unverified: [], unchecked: [], score: 100, slack: 0, unknowns: 0 }) as Evaluated;
  // Both read $4,700 today. One is the whole payment; the other is before property tax, which may take it past $5,000.
  const rows = [row("whole", 4_700), row("before-tax", 4_700, true)];
  expect(relaxations(rows, [c!], "buy", new Set()).map((r) => [r.label, r.adds])).toEqual([
    ['Make "Under $4,500 a month" a nice-to-have', 2], ["Payment up to $5,000/mo", 1],
  ]);
  expect(gapText(c!, rows[0]!.receipts[0], "buy")).toBe("$200/mo over");
  expect(gapText(c!, rows[1]!.receipts[0], "buy")).toBe("at least $200/mo over");
  // The loosened criterion keeps the user's words.
  expect(relabel(c!, { kind: "payment", maxMonthly: 5_000 }, "buy")).toBe("Under $5,000 a month");
  const vague = normalizeLedger([{ label: "Affordable monthly payment", tier: "computed", mode: "filter", check: { kind: "payment", maxMonthly: 4_500 } }])[0]!;
  expect(relabel(vague, { kind: "payment", maxMonthly: 5_000 }, "buy")).toBe("Affordable monthly payment (up to $5,000/mo)");
});
