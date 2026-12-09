// "Under $X a month": what the receipt says for each state a home's payment can be in, and
// that a payment still missing a part is never a pass.
import { expect, test } from "bun:test";
import type { PropertyRecord } from "../src/data/records.ts";
import type { Listing } from "../src/data/rentcast.ts";
import { evaluate, type Receipt } from "../src/engine/evaluate.ts";
import { normalizeLedger, type CheckSpec } from "../src/engine/ledger.ts";
import { maxPriceFor, principalAndInterest } from "../src/engine/payment.ts";

// $462,500 with 20% down is a $370,000 loan: $2,339/mo at 6.5% over 30 years.
const HOUSE: Listing = { id: "h", formattedAddress: "9 Elm St", propertyType: "Single Family", price: 462_500 };
const TOWNHOUSE: Listing = { ...HOUSE, propertyType: "Townhouse" };
const TERMS = "(20% down, 6.5% assumed over 30 years)";
/** A record whose latest tax bill is $3,600: $300 a month. */
const TAXED: PropertyRecord = { id: "h", propertyTaxes: { "2024": { year: 2024, total: 3_300 }, "2025": { year: 2025, total: 3_600 } } } as PropertyRecord;

const pay = (maxMonthly: number, more: object = {}) => ({ kind: "payment", maxMonthly, ...more }) as CheckSpec;
/** The receipt for one home; `record` undefined means it hasn't been looked up, null that there is none. */
function receiptFor(l: Listing, check: CheckSpec, record?: PropertyRecord | null, intent: "buy" | "rent" = "buy"): Receipt {
  const records = new Map<string, PropertyRecord | null>(record === undefined ? [] : [[l.id, record]]);
  return evaluate([l], normalizeLedger([{ label: "It", tier: "computed", mode: "filter", check }]), intent, { records })[0]!.receipts[0]!;
}

/** [what, the home, the limit and terms, its record, status, the receipt's words, flags] */
const CASES: [what: string, home: Listing, check: CheckSpec, record: PropertyRecord | null | undefined, status: string, evidence: string, flags?: Partial<Receipt>][] = [
  ["over the limit on principal and interest alone: a miss, with nothing looked up",
    HOUSE, pay(2_000), undefined, "missed", `At least $2,339/mo: principal and interest alone, before property tax and any HOA fee ${TERMS}`, { atLeast: true }],
  ["over the limit once the listed HOA fee is added: a miss before tax is known",
    { ...TOWNHOUSE, hoa: { fee: 700 } }, pay(3_000), undefined, "missed", `At least $3,039/mo: $2,339 principal and interest + $700 HOA, before property tax ${TERMS}`, { atLeast: true }],
  ["under the limit before tax: not a pass, and not checked yet",
    HOUSE, pay(3_000), undefined, "unknown", `$2,339/mo so far: $2,339 principal and interest; no HOA fee listed ${TERMS}. Property tax comes from public records, looked up for the homes shown`, { atLeast: true, unchecked: true }],
  ["a house with its tax bill in: the whole payment, under the limit",
    HOUSE, pay(3_000), TAXED, "met", `Est. $2,639/mo: $2,339 principal and interest + $300 property tax (2025 bill); no HOA fee listed ${TERMS}`],
  ["the whole payment, over the limit",
    HOUSE, pay(2_500), TAXED, "missed", `Est. $2,639/mo: $2,339 principal and interest + $300 property tax (2025 bill); no HOA fee listed ${TERMS}`],
  ["a townhouse with tax and a listed HOA fee",
    { ...TOWNHOUSE, hoa: { fee: 85 } }, pay(3_000), TAXED, "met", `Est. $2,724/mo: $2,339 principal and interest + $300 property tax (2025 bill) + $85 HOA ${TERMS}`],
  ["a townhouse whose HOA fee is only on the property record",
    TOWNHOUSE, pay(3_000), { ...TAXED, hoa: { fee: 120 } }, "met", `Est. $2,759/mo: $2,339 principal and interest + $300 property tax (2025 bill) + $120 HOA ${TERMS}`],
  ["a townhouse with no HOA fee stated anywhere: unknown, because it usually has one",
    TOWNHOUSE, pay(3_000), TAXED, "unknown", `$2,639/mo so far: $2,339 principal and interest + $300 property tax (2025 bill) ${TERMS}. Neither the listing nor the property record states an HOA fee, and a townhouse usually has one`, { atLeast: true }],
  ["no public record for the home",
    HOUSE, pay(3_000), null, "unknown", `$2,339/mo so far: $2,339 principal and interest; no HOA fee listed ${TERMS}. No public property record found, so no property tax`, { atLeast: true }],
  ["a record with no tax bill on it",
    HOUSE, pay(3_000), { id: "h" } as PropertyRecord, "unknown", `$2,339/mo so far: $2,339 principal and interest; no HOA fee listed ${TERMS}. The property record doesn't list a tax bill`, { atLeast: true }],
  ["the user's own rate, down payment and term, not called assumed",
    HOUSE, pay(4_000, { ratePercent: 5.5, downPercent: 10, termYears: 15 }), TAXED, "met", "Est. $3,701/mo: $3,401 principal and interest + $300 property tax (2025 bill); no HOA fee listed (10% down, 5.5% over 15 years)"],
  ["paying cash: no loan, so tax and HOA are the payment",
    HOUSE, pay(500, { downPercent: 100 }), TAXED, "met", "Est. $300/mo: $0 principal and interest + $300 property tax (2025 bill); no HOA fee listed (100% down, 6.5% assumed over 30 years)"],
  ["a home that isn't listed, figured on its value estimate and labeled so",
    { ...HOUSE, price: undefined, offMarket: true, estimate: { value: 462_500 } }, pay(3_000), TAXED, "met",
    "Est. $2,639/mo: $2,339 principal and interest + $300 property tax (2025 bill); no HOA fee listed (20% down, 6.5% assumed over 30 years; on an automated value estimate, not an asking price)"],
  ["a home that isn't listed and has no estimate",
    { ...HOUSE, price: undefined, offMarket: true }, pay(3_000), TAXED, "unknown", "Not on the market and no value estimate, so no payment can be figured"],
];
for (const [what, home, check, record, status, evidence, flags] of CASES) {
  test(what, () => {
    const r = receiptFor(home, check, record);
    expect(r).toMatchObject({ status, evidence });
    expect({ atLeast: r.atLeast, unchecked: r.unchecked }).toEqual({ atLeast: flags?.atLeast, unchecked: flags?.unchecked });
  });
}

test("a mortgage payment isn't checked against a rental", () => {
  expect(receiptFor({ ...HOUSE, price: 2_400 }, pay(3_000), undefined, "rent")).toMatchObject({ status: "unknown", evidence: "A mortgage payment doesn't apply to a rental; use a rent limit instead" });
});

test("a payment that's still missing a part keeps a home out of the confirmed matches", () => {
  const ledger = normalizeLedger([{ label: "Under $3,000 a month", tier: "computed", mode: "filter", check: pay(3_000) }]);
  const [before] = evaluate([HOUSE], ledger, "buy", { records: new Map() });
  expect(before).toMatchObject({ misses: [], unverified: [ledger[0]!.id], unchecked: [ledger[0]!.id] });
  const [after] = evaluate([HOUSE], ledger, "buy", { records: new Map([["h", TAXED]]) });
  expect(after).toMatchObject({ misses: [], unverified: [], unchecked: [] });
});

test("the ledger says how the payment is figured, what it leaves out, and that the rate is assumed", () => {
  const [assumed, given] = normalizeLedger([
    { label: "Under $3,000 a month", tier: "listed", mode: "filter", check: pay(3_000) },
    { label: "Under $3,000 a month", tier: "listed", mode: "filter", check: pay(3_000, { ratePercent: 5.9 }) },
  ]);
  expect(assumed!.tier).toBe("computed");
  expect(assumed!.method).toBe("Estimated monthly payment: principal and interest (20% down, 6.5% assumed over 30 years), plus the HOA fee from the listing and the latest property tax bill from public records, looked up for the homes shown. Not included: homeowner's insurance and mortgage insurance. An estimate, not a loan quote. The rate is an assumption: give yours for a closer figure.");
  expect(given!.method).toContain("(20% down, 5.9% over 30 years)");
  expect(given!.method).not.toContain("assum");
});

test("the price ceiling for a payment is the last price whose principal and interest fit", () => {
  const check = { kind: "payment", maxMonthly: 3_000 } as const;
  const ceiling = maxPriceFor(3_000, check)!;
  expect(ceiling).toBe(593_290);
  expect(principalAndInterest(ceiling, check)).toBeLessThanOrEqual(3_000);
  expect(principalAndInterest(ceiling + 1_000, check)).toBeGreaterThan(3_000);
  // Nothing borrowed: no price is ruled out by the loan.
  expect(maxPriceFor(3_000, { ...check, downPercent: 100 })).toBeUndefined();
});
