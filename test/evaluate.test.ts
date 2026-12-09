import { expect, test } from "bun:test";
import { evaluate, rank } from "../src/engine/evaluate.ts";
import { normalizeLedger, type CheckSpec } from "../src/engine/ledger.ts";
import type { Listing } from "../src/data/rentcast.ts";
import { LISTINGS } from "./fixtures.ts";

const ledger = normalizeLedger([
  { label: "3+ beds", tier: "listed", mode: "filter", check: { kind: "field", field: "bedrooms", op: ">=", value: 3 } },
  { label: "Under $750K", tier: "listed", mode: "filter", check: { kind: "field", field: "price", op: "<=", value: 750000 } },
  { label: "Built after 1990", tier: "listed", mode: "preference", check: { kind: "field", field: "yearBuilt", op: ">=", value: 1990 } },
  { label: "No HOA", tier: "listed", mode: "preference", check: { kind: "field", field: "hoaFee", op: "<=", value: 0 } },
  { label: "Quiet street", tier: "judged", mode: "preference", check: { kind: "other" } },
]);

test("filters exclude, preferences rank", () => {
  const rows = evaluate(LISTINGS, ledger, "buy");
  const matches = rank(rows.filter((r) => r.misses.length === 0)).map((r) => r.listing.id);
  expect(matches).toEqual(["a", "d"]); // b is over budget, c has 2 beds
  expect(rows.find((r) => r.listing.id === "b")!.misses).toEqual(["under-750k"]);
});

test("missing data is unknown, never a pass or a fail", () => {
  const d = evaluate(LISTINGS, ledger, "buy").find((r) => r.listing.id === "d")!;
  const hoa = d.receipts.find((r) => r.criterionId === "no-hoa")!;
  expect(hoa.status).toBe("unknown");
  expect(hoa.evidence).toContain("doesn't state");
});

test("judged criteria stay in the ledger, marked unverifiable", () => {
  const quiet = ledger.find((c) => c.label === "Quiet street")!;
  expect(quiet.note).toContain("Can't verify");
  const a = evaluate(LISTINGS, ledger, "buy").find((r) => r.listing.id === "a")!;
  expect(a.receipts.find((r) => r.criterionId === quiet.id)!.status).toBe("unknown");
  expect(a.score).toBe(100); // judged-without-check doesn't drag the score
});

test("evidence cites the listing", () => {
  const a = evaluate(LISTINGS, ledger, "buy").find((r) => r.listing.id === "a")!;
  expect(a.receipts[1]!.evidence).toBe("$700K (listing)");
});

// --- What the listing states, read back in words ----------------------------------------

const LISTED: Listing = {
  id: "x", formattedAddress: "9 Elm St", bedrooms: 3, bathrooms: 2.5, squareFootage: 1_850, lotSize: 6_200, yearBuilt: 1987,
  propertyType: "Townhouse", price: 462_500, daysOnMarket: 12, hoa: { fee: 85 },
};
const receiptFor = (l: Listing, check: CheckSpec, intent: "buy" | "rent" = "buy") =>
  evaluate([l], normalizeLedger([{ label: "It", tier: "listed", mode: "filter", check }]), intent)[0]!.receipts[0]!;
const listed = (field: string, op: string, value: unknown) => ({ kind: "field", field, op, value }) as CheckSpec;

/** [the check, status, the receipt's words, the listing if not the one above, intent] */
const READ_BACK: [check: CheckSpec, status: string, evidence: string, listing?: Listing, intent?: "rent"][] = [
  [listed("price", "<=", 500_000), "met", "$463K (listing)"],
  [listed("price", "<=", 2_000), "missed", "$2,150/mo (listing)", { ...LISTED, price: 2_150 }, "rent"],
  [listed("bedrooms", ">=", 4), "missed", "3 bed (listing)"],
  [listed("bathrooms", ">=", 2), "met", "2.5 bath (listing)"],
  [listed("squareFootage", ">=", 1_800), "met", "1,850 sqft (listing)"],
  [listed("lotSize", ">=", 8_000), "missed", "6,200 sqft lot (listing)"],
  [listed("yearBuilt", ">=", 1990), "missed", "built 1987 (listing)"],
  [listed("hoaFee", "<=", 100), "met", "HOA $85/mo (listing)"],
  [listed("daysOnMarket", "<=", 7), "missed", "12 days on market (listing)"],
  [listed("pricePerSqft", "<=", 300), "met", "$250/sqft (listing)"],
  [listed("propertyType", "in", ["Condo", "townhouse"]), "met", "Townhouse (listing)"],
  [listed("propertyType", "in", ["Single Family"]), "missed", "Townhouse (listing)"],
  [listed("propertyType", "=", "Townhouse"), "met", "Townhouse (listing)"],
  // What the listing leaves out is unknown, in the listing's terms.
  [listed("lotSize", ">=", 5_000), "unknown", "Listing doesn't state lot size", { ...LISTED, lotSize: undefined }],
  [listed("pricePerSqft", "<=", 300), "unknown", "Listing doesn't state price per sqft", { ...LISTED, squareFootage: undefined }],
];
for (const [check, status, evidence, listing, intent] of READ_BACK) {
  const k = check as { field: string; op: string; value: unknown };
  test(`${k.field} ${k.op} ${JSON.stringify(k.value)}: ${status}, "${evidence}"`, () => {
    expect(receiptFor(listing ?? LISTED, check, intent)).toMatchObject({ status, evidence });
  });
}

test("a home that isn't listed is judged on price per sqft from its estimate, labeled as one, or is unknown without a size", () => {
  const unlisted: Listing = { ...LISTED, offMarket: true, price: undefined, daysOnMarket: undefined, estimate: { value: 425_500, low: 400_000, high: 450_000 } };
  expect(receiptFor(unlisted, listed("pricePerSqft", "<=", 250))).toMatchObject({ status: "met", evidence: "Est. $230/sqft (automated value estimate; not listed)", value: 230 });
  expect(receiptFor(unlisted, listed("pricePerSqft", "<=", 200)).status).toBe("missed");
  expect(receiptFor({ ...unlisted, squareFootage: undefined }, listed("pricePerSqft", "<=", 250))).toMatchObject({ status: "unknown", evidence: "Not on the market; square footage not on record" });
  expect(receiptFor(unlisted, listed("daysOnMarket", "<=", 7))).toMatchObject({ status: "unknown", evidence: "Not on the market" });
});
