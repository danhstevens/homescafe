import { expect, test } from "bun:test";
import { evaluate, rank } from "../src/engine/evaluate.ts";
import { normalizeLedger } from "../src/engine/ledger.ts";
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
