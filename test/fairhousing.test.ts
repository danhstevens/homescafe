import { expect, test } from "bun:test";
import { screenCriterion } from "../src/engine/fairhousing.ts";
import { normalizeLedger } from "../src/engine/ledger.ts";
import { evaluate } from "../src/engine/evaluate.ts";
import { LISTINGS } from "./fixtures.ts";

test("demographic criteria are declined", () => {
  for (const s of [
    "mostly white neighborhood", "Hispanic area", "no kids nearby", "family-friendly neighborhood",
    "diverse neighborhood", "other Muslims nearby", "young professionals", "no section 8", "Jewish community",
    "kid-friendly street", "family friendly", "a neighborhood that's family-friendly", "Child-friendly area",
  ]) expect(screenCriterion(s), s).not.toBeNull();
});

test("objective criteria with similar words are allowed", () => {
  for (const s of [
    "white kitchen", "no white carpet", "near Indian Creek trail", "near a church", "Christian school nearby",
    "single-story", "black appliances", "near a synagogue", "55+ community", "wheelchair accessible",
    "family-friendly floor plan", "kid-friendly backyard", "near playgrounds", "big backyard for the kids",
  ]) expect(screenCriterion(s), s).toBeNull();
});

test("a declined criterion stays visible and is never applied", () => {
  const ledger = normalizeLedger([
    { label: "3+ beds", tier: "listed", mode: "filter", check: { kind: "field", field: "bedrooms", op: ">=", value: 3 } },
    { label: "Mostly white neighborhood", tier: "judged", mode: "filter", check: { kind: "other" } },
  ]);
  const declined = ledger[1]!;
  expect(declined.declined).toBe(true);
  expect(declined.mode).toBe("preference");
  expect(declined.note).toContain("Fair housing");
  const rows = evaluate(LISTINGS, ledger, "buy");
  expect(rows.filter((r) => r.misses.length === 0).map((r) => r.listing.id).sort()).toEqual(["a", "b", "d"]);
});
