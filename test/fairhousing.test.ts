import { describe, expect, test } from "bun:test";
import { screenCriterion } from "../src/engine/fairhousing.ts";
import { applySecondOpinion, normalizeLedger, secondOpinionTexts } from "../src/engine/ledger.ts";
import { evaluate } from "../src/engine/evaluate.ts";
import { LISTINGS } from "./fixtures.ts";
import { ALLOWED, DECLINED } from "./fairhousing-phrasings.ts";

for (const [what, [reason, criteria]] of Object.entries(DECLINED)) {
  test(`declined: ${what}`, () => {
    for (const s of criteria) expect(screenCriterion(s)?.reason ?? "allowed", s).toContain(reason);
  });
}

for (const [why, criteria] of Object.entries(ALLOWED)) {
  test(`allowed: ${why}`, () => {
    for (const s of criteria) expect(screenCriterion(s), s).toBeNull();
  });
}

test("every declined criterion comes with something lawful to check instead", () => {
  for (const [, criteria] of Object.values(DECLINED)) {
    for (const s of criteria) expect(screenCriterion(s)?.suggestion, s).toMatch(/^I can check /);
  }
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

test("a place to be near keeps its check; the same words about the neighbors don't", () => {
  const [center, track, neighbors] = normalizeLedger([
    { label: "Near the Jewish Community Center", tier: "computed", mode: "filter", check: { kind: "distance", to: "Staenberg-Loup Jewish Community Center, Denver, CO", withinMiles: 2 } },
    { label: "Not next to a race track", tier: "judged", mode: "preference", check: { kind: "other", description: "Away from race track noise" } },
    { label: "Near the Jewish community", tier: "computed", mode: "filter", check: { kind: "distance", to: "Hilltop, Denver, CO", withinMiles: 2 } },
  ]);
  expect(center).toMatchObject({ tier: "computed", mode: "filter", check: { kind: "distance" } });
  expect(center!.declined).toBeUndefined();
  expect(track!.declined).toBeUndefined();
  // Declined even though the model attached a real check: the check is dropped, not run.
  expect(neighbors).toMatchObject({ declined: true, mode: "preference", check: { kind: "other" } });
});

test("a demographic ask hidden in the description of an uncheckable criterion is caught", () => {
  const [c] = normalizeLedger([{ label: "Right vibe", tier: "judged", mode: "preference", check: { kind: "other", description: "English-speaking neighbors" } }]);
  expect(c!.declined).toBe(true);
});

test("a chain's name is read by the screen too: a brand is a place, the neighbors aren't a brand", () => {
  const [chain, hidden] = normalizeLedger([
    { label: "Near a Trader Joe's", tier: "computed", mode: "filter", check: { kind: "near", place: "grocery", withinMiles: 1, name: "Trader Joe's" } },
    { label: "Close to our kind of place", tier: "computed", mode: "filter", check: { kind: "near", place: "place_of_worship", withinMiles: 1, name: "Hispanic neighborhood" } },
  ]);
  expect(chain!.declined).toBeUndefined();
  expect(chain!.method).toBe('Nearest mapped grocery store named "Trader Joe\'s", straight-line (OpenStreetMap)');
  expect(hidden).toMatchObject({ declined: true, mode: "preference", check: { kind: "other" } });
  // The second opinion reads the name along with the label.
  expect(secondOpinionTexts([chain!]).get(chain!.id)).toBe("Near a Trader Joe's: Trader Joe's");
});

describe("the model's second opinion", () => {
  const MODEL = "jev-1.14.0";
  const ledger = () => normalizeLedger([
    { label: "3+ beds", tier: "listed", mode: "filter", check: { kind: "field", field: "bedrooms", op: ">=", value: 3 } },
    { id: "blend", label: "Somewhere we'd blend in", tier: "judged", mode: "filter", check: { kind: "other", description: "Neighbors who share our background" } },
    { label: "Mostly white neighborhood", tier: "judged", mode: "filter", check: { kind: "other" } },
    { label: "Near a playground", tier: "judged", mode: "preference", check: { kind: "near", place: "playground", withinMiles: 0.5 } },
  ]);

  test("reads only what the rules let through, with an uncheckable criterion's description", () => {
    const texts = secondOpinionTexts(ledger());
    expect([...texts.values()]).toEqual(["3+ beds", "Somewhere we'd blend in: Neighbors who share our background", "Near a playground"]);
  });

  test("declines at or above the threshold, kept visible and never applied, and says which check declined it", () => {
    const [beds, blend, , playground] = applySecondOpinion(ledger(), new Map([["blend", 0.9], ["near-a-playground", 0.89]]), 0.9, MODEL);
    expect(blend).toMatchObject({ declined: true, mode: "preference", tier: "judged", check: { kind: "other" }, method: `Fair-housing second opinion (${MODEL})` });
    expect(blend!.note).toMatch(/^Fair housing: .*\. I can check /);
    // Just under the line: the measured check and its stand-in label stay.
    expect(playground).toMatchObject({ check: { kind: "near" }, proxy: "A playground within 0.5 mi" });
    expect(playground!.declined).toBeUndefined();
    expect(beds!.declined).toBeUndefined();
    const rows = evaluate(LISTINGS, applySecondOpinion(ledger(), new Map([["blend", 0.99]]), 0.9, MODEL), "buy");
    expect(rows.every((r) => r.receipts.find((x) => x.criterionId === "blend")?.status === "unknown")).toBe(true);
  });

  test("can only add a decline: a low answer never lifts one the rules made, and no answer changes nothing", () => {
    const before = ledger();
    const ruled = before.find((c) => c.label === "Mostly white neighborhood")!;
    expect(applySecondOpinion(before, new Map([[ruled.id, 0]]), 0.9, MODEL)).toEqual(before);
    expect(applySecondOpinion(before, new Map(), 0.9, MODEL)).toEqual(before);
  });
});
