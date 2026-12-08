import type { Listing } from "../data/rentcast.ts";
import type { Criterion, ListedField } from "./ledger.ts";

export type Status = "met" | "missed" | "unknown";
export type Receipt = { criterionId: string; status: Status; evidence: string };

export type Evaluated = {
  listing: Listing;
  receipts: Receipt[];
  /** Hard filters this home misses. */
  misses: string[];
  /** 0-100, from preferences only. */
  score: number;
  unknowns: number;
};

const money = (n: number) => (n >= 1000 ? `$${Math.round(n / 1000).toLocaleString()}K` : `$${n.toLocaleString()}`);

function fieldValue(l: Listing, f: ListedField): number | string | undefined {
  switch (f) {
    case "hoaFee": return l.hoa?.fee ?? undefined;
    case "pricePerSqft": return l.price && l.squareFootage ? Math.round(l.price / l.squareFootage) : undefined;
    default: return l[f] ?? undefined;
  }
}

function describe(f: ListedField, v: number | string, intent: "buy" | "rent"): string {
  switch (f) {
    case "price": return intent === "rent" ? `$${Number(v).toLocaleString()}/mo` : money(Number(v));
    case "bedrooms": return `${v} bed`;
    case "bathrooms": return `${v} bath`;
    case "squareFootage": return `${Number(v).toLocaleString()} sqft`;
    case "lotSize": return `${Number(v).toLocaleString()} sqft lot`;
    case "yearBuilt": return `built ${v}`;
    case "hoaFee": return `HOA $${v}/mo`;
    case "daysOnMarket": return `${v} days on market`;
    case "pricePerSqft": return `$${v}/sqft`;
    case "propertyType": return String(v);
  }
}

export function checkCriterion(l: Listing, c: Criterion, intent: "buy" | "rent"): Receipt {
  const r = (status: Status, evidence: string): Receipt => ({ criterionId: c.id, status, evidence });
  const check = c.check;
  if (check.kind === "other") return r("unknown", c.note ?? "Not checked");

  let v = fieldValue(l, check.field);
  // A listing with no HOA field is not proof of $0 HOA; leave unknown.
  if (v == null) return r("unknown", `Listing doesn't state ${check.field === "hoaFee" ? "an HOA fee" : check.field}`);
  const ev = `${describe(check.field, v, intent)} (listing)`;

  if (check.op === "in" || typeof check.value === "string" || Array.isArray(check.value)) {
    const want = (Array.isArray(check.value) ? check.value : [String(check.value)]).map((s) => s.toLowerCase());
    return r(want.includes(String(v).toLowerCase()) ? "met" : "missed", ev);
  }
  const n = Number(v);
  const target = check.value;
  const ok = check.op === "<=" ? n <= target : check.op === ">=" ? n >= target : n === target;
  return r(ok ? "met" : "missed", ev);
}

export function evaluate(listings: Listing[], ledger: Criterion[], intent: "buy" | "rent"): Evaluated[] {
  const prefs = ledger.filter((c) => c.mode === "preference" && c.check.kind !== "other");
  const totalWeight = prefs.reduce((s, c) => s + c.weight, 0);
  return listings.map((listing) => {
    const receipts = ledger.map((c) => checkCriterion(listing, c, intent));
    const byId = new Map(receipts.map((r) => [r.criterionId, r]));
    const misses = ledger.filter((c) => c.mode === "filter" && byId.get(c.id)?.status === "missed").map((c) => c.id);
    let got = 0;
    for (const c of prefs) {
      const s = byId.get(c.id)!.status;
      got += c.weight * (s === "met" ? 1 : s === "unknown" ? 0.4 : 0);
    }
    const score = totalWeight ? Math.round((100 * got) / totalWeight) : 100;
    const unknowns = receipts.filter((r) => r.status === "unknown" && ledger.find((c) => c.id === r.criterionId)!.check.kind !== "other").length;
    return { listing, receipts, misses, score, unknowns };
  });
}

/** Matches first by fit score, then fewer unknowns, then newest listing. */
export function rank(rows: Evaluated[]): Evaluated[] {
  return [...rows].sort((a, b) =>
    b.score - a.score ||
    a.unknowns - b.unknowns ||
    (a.listing.daysOnMarket ?? 9999) - (b.listing.daysOnMarket ?? 9999),
  );
}
