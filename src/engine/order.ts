import { rank, type Evaluated } from "./evaluate.ts";
import { isActive, type Criterion } from "./ledger.ts";
import { plausibleSize } from "./pricing.ts";

/**
 * The order homes are listed in. "fit" is the default ranking. Any other sort
 * still puts homes confirmed on every must-have ahead of ones with a must-have
 * we couldn't verify, then orders by the chosen measure; homes without that
 * measure (no price, no size) come last, in fit order.
 */
export const SORTS = ["fit", "price_low", "price_high", "newest", "largest", "closest"] as const;
export type Sort = (typeof SORTS)[number];

/** A sort as applied: `criterionId` is set for "closest" (the commute, distance or place criterion it measures). */
export type Order = { sort: Sort; criterionId?: string };

export const BY_FIT: Order = { sort: "fit" };

/** Criteria a "closest" sort can measure: each has a number (minutes or miles) where smaller is closer. */
const MEASURED = ["commute", "distance", "near"] as const;
const isMeasured = (c: Criterion) => isActive(c) && (MEASURED as readonly string[]).includes(c.check.kind);

export function closestOptions(ledger: Criterion[]): Criterion[] {
  // Commutes first, then named places, then place types: the order people usually mean by "closest".
  return MEASURED.flatMap((kind) => ledger.filter((c) => isMeasured(c) && c.check.kind === kind));
}

/**
 * Settles what a requested sort means for this ledger. "closest" needs a
 * criterion to measure: the one asked for, else the first commute, distance or
 * place criterion. With none, there's nothing to be closest to, so it's fit.
 */
export function resolveOrder(sort: Sort | undefined, criterionId: string | undefined, ledger: Criterion[]): Order {
  if (!sort || sort === "fit") return BY_FIT;
  if (sort !== "closest") return { sort };
  const options = closestOptions(ledger);
  const c = options.find((x) => x.id === criterionId) ?? options[0];
  return c ? { sort, criterionId: c.id } : BY_FIT;
}

/** In words, for the widget and the model: "price, lowest first". */
export function orderLabel(by: Order, ledger: Criterion[]): string {
  switch (by.sort) {
    case "fit": return "best fit";
    case "price_low": return "price, lowest first";
    case "price_high": return "price, highest first";
    case "newest": return "newest listing first";
    case "largest": return "size, largest first";
    case "closest": return `closest first for "${ledger.find((c) => c.id === by.criterionId)?.label ?? "your place"}"`;
  }
}

/** The number a sort orders by, where smaller sorts first; undefined when the home doesn't have it. */
function measure(e: Evaluated, by: Order): number | undefined {
  const l = e.listing;
  // A home that isn't listed has no asking price; its estimate stands in, and is labeled as one wherever it's shown.
  const price = l.offMarket ? l.estimate?.value : l.price;
  switch (by.sort) {
    case "fit": return undefined;
    case "price_low": return price;
    case "price_high": return price == null ? undefined : -price;
    case "newest": return l.offMarket ? undefined : l.daysOnMarket;
    case "largest": return plausibleSize(l) ? -l.squareFootage! : undefined;
    case "closest": {
      const r = e.receipts.find((x) => x.criterionId === by.criterionId);
      return r && r.status !== "unknown" ? r.value : undefined;
    }
  }
}

export function order(rows: Evaluated[], by: Order = BY_FIT): Evaluated[] {
  const ranked = rank(rows);
  if (by.sort === "fit") return ranked;
  const keyed = ranked.map((e, i) => ({ e, i, v: measure(e, by) }));
  return keyed.sort((a, b) =>
    Number(a.e.unverified.length > 0) - Number(b.e.unverified.length > 0) ||
    Number(a.v == null) - Number(b.v == null) ||
    (a.v ?? 0) - (b.v ?? 0) ||
    a.i - b.i,
  ).map((x) => x.e);
}
