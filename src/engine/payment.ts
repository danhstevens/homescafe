import { config } from "../config.ts";
import type { Listing } from "../data/rentcast.ts";
import { latestPropertyTax, type PropertyRecord } from "../data/records.ts";
import type { CheckOf } from "./ledger.ts";
import type { Receipt } from "./evaluate.ts";

/**
 * "Under $4,500 a month": an estimated monthly payment for a home for sale. Principal and
 * interest are arithmetic on the asking price and the loan terms, so every home has them at
 * once. The HOA fee comes from the listing (or the property record) and property tax from the
 * record, which is looked up only for the homes shown. Each part can only add to the payment,
 * so a home already over the limit on what's known is a miss without looking anything up, and a
 * home under it isn't a pass until the rest is in.
 *
 * Insurance and mortgage insurance aren't included: there's no data for either.
 */
type Payment = CheckOf<"payment">;

export const DEFAULT_DOWN_PERCENT = 20;
export const DEFAULT_TERM_YEARS = 30;

/** The loan terms a payment is figured on; `assumed` when the rate is the server's, not the user's. */
export function loanTerms(c: Payment) {
  return {
    down: c.downPercent ?? DEFAULT_DOWN_PERCENT,
    rate: c.ratePercent ?? config.mortgageRatePercent,
    years: c.termYears ?? DEFAULT_TERM_YEARS,
    assumed: c.ratePercent == null,
  };
}

/** Monthly principal and interest per dollar of price, after the down payment. */
function perDollar(c: Payment): number {
  const { down, rate, years } = loanTerms(c);
  const n = years * 12, r = rate / 100 / 12;
  return (1 - down / 100) * (r === 0 ? 1 / n : r / (1 - (1 + r) ** -n));
}

export const principalAndInterest = (price: number, c: Payment) => price * perDollar(c);

/** The most a home can cost and still have principal and interest alone under `monthly`. No limit when nothing is borrowed. */
export function maxPriceFor(monthly: number, c: Payment): number | undefined {
  const k = perDollar(c);
  return k > 0 ? Math.floor(monthly / k) : undefined;
}

/** "20% down, 6.5% over 30 years", saying so when the rate is an assumption. */
export function termsText(c: Payment): string {
  const { down, rate, years, assumed } = loanTerms(c);
  return `${down}% down, ${rate}% ${assumed ? "assumed " : ""}over ${years} years`;
}

const part = (n: number) => `$${Math.round(n).toLocaleString()}`;
export const perMonth = (n: number) => `${part(n)}/mo`;

/** Homes that usually carry an HOA fee: one that isn't stated can't be taken as none. */
const USUALLY_HAS_HOA = new Set(["Condo", "Townhouse"]);

export function checkPayment(l: Listing, criterionId: string, c: Payment, intent: "buy" | "rent", records?: Map<string, PropertyRecord | null>): Receipt {
  const r = (status: Receipt["status"], evidence: string, value?: number, more: Partial<Receipt> = {}): Receipt => ({ criterionId, status, evidence, value, ...more });
  if (intent === "rent") return r("unknown", "A mortgage payment doesn't apply to a rental; use a rent limit instead");
  const price = l.offMarket ? l.estimate?.value : l.price;
  if (price == null) return r("unknown", l.offMarket ? "Not on the market and no value estimate, so no payment can be figured" : "Listing doesn't state a price");
  const basis = l.offMarket ? "; on an automated value estimate, not an asking price" : "";
  const terms = `(${termsText(c)}${basis})`;
  const max = c.maxMonthly;

  const pi = principalAndInterest(price, c);
  if (pi > max) return r("missed", `At least ${perMonth(pi)}: principal and interest alone, before property tax and any HOA fee ${terms}`, pi, { atLeast: true });

  const looked = records?.has(l.id) ?? false;
  const rec = looked ? records!.get(l.id) : undefined;
  const hoa = l.hoa?.fee ?? rec?.hoa?.fee;
  const tax = latestPropertyTax(rec);
  const known = pi + (hoa ?? 0) + (tax ? tax.total / 12 : 0);
  // An attached home with no HOA fee stated anywhere still has one to add; a house without one is taken as having none.
  const hoaOpen = hoa == null && USUALLY_HAS_HOA.has(l.propertyType ?? "");
  const whole = !!tax && !hoaOpen;
  const parts = [`${part(pi)} principal and interest`, ...(tax ? [`${part(tax.total / 12)} property tax (${tax.year} bill)`] : []), ...(hoa != null ? [`${part(hoa)} HOA`] : [])].join(" + ")
    + (hoa == null && !hoaOpen ? "; no HOA fee listed" : "");
  if (known > max) {
    const before = [...(tax ? [] : ["property tax"]), ...(hoaOpen ? ["any HOA fee"] : [])].join(" and ");
    return r("missed", `${whole ? "Est." : "At least"} ${perMonth(known)}: ${parts}${before ? `, before ${before}` : ""} ${terms}`, known, whole ? {} : { atLeast: true });
  }

  // Under the limit on what's known. It's a pass only once nothing is left to add.
  const sofar = `${perMonth(known)} so far: ${parts} ${terms}`;
  if (!looked) return r("unknown", `${sofar}. Property tax comes from public records, looked up for the homes shown`, known, { atLeast: true, unchecked: true });
  if (!rec) return r("unknown", `${sofar}. No public property record found, so no property tax`, known, { atLeast: true });
  if (!tax) return r("unknown", `${sofar}. The property record doesn't list a tax bill`, known, { atLeast: true });
  if (hoaOpen) return r("unknown", `${sofar}. Neither the listing nor the property record states an HOA fee, and a ${l.propertyType!.toLowerCase()} usually has one`, known, { atLeast: true });
  return r("met", `Est. ${perMonth(known)}: ${parts} ${terms}`, known);
}
