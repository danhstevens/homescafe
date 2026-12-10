import type { Listing } from "../data/rentcast.ts";
import { latestPropertyTax, type PropertyRecord } from "../data/records.ts";
import { checkPayment } from "./payment.ts";
import { isActive, isDescribed, type CheckOf, type Criterion, type ListedField, type RecordDescribed } from "./ledger.ts";

export type Status = "met" | "missed" | "unknown";
export type Receipt = {
  criterionId: string;
  status: Status;
  evidence: string;
  /** The measured number behind the verdict (price, minutes, miles, feet), for near misses and relaxations. */
  value?: number;
  /** The value is a floor, not the whole figure: a payment before property tax, say. More can only be added to it. */
  atLeast?: true;
  /** Unknown only because we haven't looked yet (per-search lookup budget, or a check still running), not because data is missing. */
  unchecked?: true;
};

export type Evaluated = {
  listing: Listing;
  receipts: Receipt[];
  /** Hard filters this home misses. */
  misses: string[];
  /** Hard filters we couldn't verify for this home (unknown is not a pass). */
  unverified: string[];
  /** The subset of unverified we simply haven't checked yet. */
  unchecked: string[];
  /** 0-100, from preferences only. */
  score: number;
  /** 0-1: how comfortably commute/distance limits are met (12 min beats 29 min on "under 30"). Tie-breaker. */
  slack: number;
  unknowns: number;
};

/** Receipts produced by async enrichment (commute, flood, places...), keyed by criterion then listing. */
export type ComputedReceipts = Map<string, Map<string, Receipt>>;
export type Context = {
  computed?: ComputedReceipts;
  /** Property records by listing id: null = no record exists, absent = not looked up. */
  records?: Map<string, PropertyRecord | null>;
  /** Per-criterion fallback evidence when a computed check couldn't run (e.g. "still loading"). */
  pending?: Map<string, string>;
};

export const money = (n: number) => (n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M` : n >= 1000 ? `$${Math.round(n / 1000).toLocaleString()}K` : `$${n.toLocaleString()}`);

function fieldValue(l: Listing, f: ListedField): number | string | undefined {
  switch (f) {
    case "hoaFee": return l.hoa?.fee ?? undefined;
    case "pricePerSqft": return l.price && l.squareFootage ? Math.round(l.price / l.squareFootage) : undefined;
    default: return l[f] ?? undefined;
  }
}

export function describeField(f: ListedField, v: number | string, intent: "buy" | "rent"): string {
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

const FIELD_NAMES: Partial<Record<ListedField, string>> = { hoaFee: "an HOA fee", squareFootage: "square footage", lotSize: "lot size", yearBuilt: "year built", pricePerSqft: "price per sqft", daysOnMarket: "days on market", propertyType: "property type" };

export function compare(n: number, op: "<=" | ">=" | "=", target: number) {
  return op === "<=" ? n <= target : op === ">=" ? n >= target : n === target;
}

function checkField(l: Listing, c: Criterion, check: CheckOf<"field">, intent: "buy" | "rent"): Receipt {
  const r = (status: Status, evidence: string, value?: number): Receipt => ({ criterionId: c.id, status, evidence, value });
  if (l.offMarket && (check.field === "price" || check.field === "pricePerSqft" || check.field === "daysOnMarket")) return checkOffMarket(l, c, check, intent);
  const v = fieldValue(l, check.field);
  // A listing with no HOA field is not proof of $0 HOA; leave unknown.
  if (v == null) return r("unknown", `Listing doesn't state ${FIELD_NAMES[check.field] ?? check.field}`);
  const ev = `${describeField(check.field, v, intent)} (listing)`;
  if (check.op === "in" || typeof check.value === "string" || Array.isArray(check.value)) {
    const want = (Array.isArray(check.value) ? check.value : [String(check.value)]).map((s) => s.toLowerCase());
    return r(want.includes(String(v).toLowerCase()) ? "met" : "missed", ev);
  }
  return r(compare(Number(v), check.op, check.value) ? "met" : "missed", ev, Number(v));
}

/** Homes that aren't on the market have no asking price: judge price on the estimate if we have one, never on a guess. */
function checkOffMarket(l: Listing, c: Criterion, check: CheckOf<"field">, intent: "buy" | "rent"): Receipt {
  const r = (status: Status, evidence: string, value?: number): Receipt => ({ criterionId: c.id, status, evidence, value });
  if (check.field === "daysOnMarket") return r("unknown", "Not on the market");
  const op = check.op as "<=" | ">=" | "=";
  const e = l.estimate;
  if (!e) {
    const sold = l.lastSalePrice && l.lastSaleDate ? `; last sold for ${money(l.lastSalePrice)} in ${l.lastSaleDate.slice(0, 4)}` : "";
    return r("unknown", `Not on the market, so no asking ${intent === "rent" ? "rent" : "price"}${sold}`);
  }
  const what = intent === "buy" ? "value" : "rent";
  if (check.field === "pricePerSqft") {
    if (!l.squareFootage) return r("unknown", "Not on the market; square footage not on record");
    const v = Math.round(e.value / l.squareFootage);
    return r(compare(v, op, Number(check.value)) ? "met" : "missed", `Est. $${v}/sqft (automated ${what} estimate; not listed)`, v);
  }
  const range = e.low && e.high ? `, range ${describeField("price", e.low, intent)} to ${describeField("price", e.high, intent)}` : "";
  const ev = `Est. ${describeField("price", e.value, intent)} (automated ${what} estimate${range}; not listed)`;
  return r(compare(e.value, op, Number(check.value)) ? "met" : "missed", ev, e.value);
}

type Features = NonNullable<PropertyRecord["features"]>;

/** Where each described feature lives on the record, and how receipts name it. */
const DESCRIBED: Record<RecordDescribed, { value: (f: Features) => string | undefined; name: string; unlisted: string }> = {
  style: { value: (f) => f.architectureType, name: "Style", unlisted: "an architectural style" },
  exterior: { value: (f) => f.exteriorType, name: "Exterior", unlisted: "an exterior material" },
  roof: { value: (f) => f.roofType, name: "Roof", unlisted: "a roof type" },
  view: { value: (f) => f.viewType, name: "View", unlisted: "a view" },
  heating: { value: (f) => f.heatingType, name: "Heating", unlisted: "a heating type" },
  cooling: { value: (f) => f.coolingType, name: "Cooling", unlisted: "a cooling type" },
  garageType: { value: (f) => f.garageType, name: "Garage", unlisted: "a garage type" },
  poolType: { value: (f) => f.poolType, name: "Pool", unlisted: "a pool type" },
  foundation: { value: (f) => f.foundationType, name: "Foundation", unlisted: "a foundation type" },
};

/** A described feature with no type on record: does the record at least say whether the thing exists? */
function existsOnRecord(feature: RecordDescribed, f: Features): boolean | undefined {
  switch (feature) {
    // Records list a garage or pool when there is one, so a detailed record without it means none.
    case "garageType": return f.garage ?? (f.garageSpaces != null ? f.garageSpaces > 0 : false);
    case "poolType": return f.pool ?? false;
    case "cooling": return f.cooling;
    case "heating": return f.heating;
    default: return undefined;
  }
}

/** True when the recorded value ("Frame / Brick Veneer") contains one of the wanted values ("Brick") as whole words. */
function recorded(value: string, wanted: string[]): boolean {
  const text = value.toLowerCase();
  return wanted.some((w) => {
    const at = text.indexOf(w.trim().toLowerCase());
    if (at < 0) return false;
    const before = text[at - 1], after = text[at + w.trim().length];
    return !/[a-z0-9]/.test(before ?? " ") && !/[a-z0-9]/.test(after ?? " ");
  });
}

function checkRecord(l: Listing, c: Criterion, check: CheckOf<"record">, records?: Context["records"]): Receipt {
  const r = (status: Status, evidence: string, value?: number): Receipt => ({ criterionId: c.id, status, evidence, value });
  if (!records?.has(l.id)) return { ...r("unknown", "Not checked yet: public records are looked up for the homes shown"), unchecked: true };
  const rec = records.get(l.id);
  if (!rec) return r("unknown", "No public property record found");
  const src = "(property record)";
  if (check.feature === "propertyTax") {
    const tax = latestPropertyTax(rec);
    if (!tax || check.value == null) return r("unknown", "Property record doesn't list property taxes");
    const total = Math.round(tax.total);
    return r(compare(total, check.op ?? "<=", check.value) ? "met" : "missed", `$${total.toLocaleString()} property tax in ${tax.year} ${src}`, total);
  }
  if (!rec.features && check.feature !== "stories") return r("unknown", "Property record has no feature details");
  const f = rec.features ?? {};
  const want = check.has ?? true;
  if (isDescribed(check.feature)) {
    const d = DESCRIBED[check.feature];
    const value = d.value(f);
    if (value) return r(recorded(value, check.is ?? []) === want ? "met" : "missed", `${d.name}: ${value} ${src}`);
    const exists = existsOnRecord(check.feature, f);
    const thing = d.name.toLowerCase();
    if (exists === false) return r(want ? "missed" : "met", `No ${thing} on the property record`);
    return r("unknown", exists ? `${d.name} on the property record, type not stated` : `Property record doesn't list ${d.unlisted}`);
  }
  // Records list a pool, fireplace or garage when there is one and never say "none"
  // (no false values in 1,100+ records), so a detailed record without it means none on record.
  const bool = (has: boolean | undefined, yes: string, no: string): Receipt =>
    has == null ? r(want ? "missed" : "met", `${no} on the property record (records list one when there is)`)
      : r(has === want ? "met" : "missed", `${has ? yes : no} ${src}`);
  switch (check.feature) {
    case "garage": {
      const yes = f.garageSpaces ? `${f.garageSpaces}-car ${f.garageType?.toLowerCase() ?? ""} garage`.replace(/\s+/g, " ") : `Garage${f.garageType ? `: ${f.garageType.toLowerCase()}` : ""}`;
      return bool(f.garage ?? (f.garageSpaces != null ? f.garageSpaces > 0 : undefined), yes, "No garage");
    }
    case "pool": return bool(f.pool, `Pool${f.poolType ? `: ${f.poolType.toLowerCase()}` : ""}`, "No pool");
    case "fireplace": return bool(f.fireplace, `Fireplace${f.fireplaceType ? `: ${f.fireplaceType.toLowerCase()}` : ""}`, "No fireplace");
    case "centralAir": {
      if (f.cooling == null) return r("unknown", "Property record doesn't list cooling");
      const central = f.cooling && /central/i.test(f.coolingType ?? "");
      const ev = f.cooling ? `Cooling: ${f.coolingType ?? "type not stated"} ${src}` : `No cooling listed ${src}`;
      if (f.cooling && !f.coolingType) return r("unknown", ev);
      return r(central === want ? "met" : "missed", ev);
    }
    case "garageSpaces":
    case "stories": {
      const n = check.feature === "stories" ? f.floorCount : f.garageSpaces ?? (f.garage === false ? 0 : undefined);
      if (n == null) return r("unknown", `Property record doesn't list ${check.feature === "stories" ? "stories" : "garage spaces"}`);
      const ev = check.feature === "stories" ? `${n} ${n === 1 ? "story" : "stories"} ${src}` : `${n === 0 ? "No" : `${n}-car`} garage ${src}`;
      return r(compare(n, check.op ?? (check.feature === "stories" ? "<=" : ">="), check.value ?? 1) ? "met" : "missed", ev, n);
    }
  }
}

export function checkCriterion(l: Listing, c: Criterion, intent: "buy" | "rent", ctx: Context = {}): Receipt {
  const check = c.check;
  if (c.declined || check.kind === "other") return { criterionId: c.id, status: "unknown", evidence: c.note ?? "Not checked" };
  if (check.kind === "field") return checkField(l, c, check, intent);
  if (check.kind === "record") return checkRecord(l, c, check, ctx.records);
  if (check.kind === "payment") return checkPayment(l, c.id, check, intent, ctx.records);
  return ctx.computed?.get(c.id)?.get(l.id)
    ?? { criterionId: c.id, status: "unknown", evidence: ctx.pending?.get(c.id) ?? c.note ?? "Not checked", ...(ctx.pending?.has(c.id) ? { unchecked: true as const } : {}) };
}

export function evaluateOne(listing: Listing, ledger: Criterion[], intent: "buy" | "rent", ctx: Context = {}): Evaluated {
  const active = ledger.filter(isActive);
  const prefs = active.filter((c) => c.mode === "preference");
  const totalWeight = prefs.reduce((s, c) => s + c.weight, 0);
  const receipts = ledger.map((c) => checkCriterion(listing, c, intent, ctx));
  const byId = new Map(receipts.map((r) => [r.criterionId, r]));
  const misses = active.filter((c) => c.mode === "filter" && byId.get(c.id)?.status === "missed").map((c) => c.id);
  const unverified = active.filter((c) => c.mode === "filter" && byId.get(c.id)?.status === "unknown").map((c) => c.id);
  const unchecked = unverified.filter((id) => byId.get(id)?.unchecked);
  let got = 0;
  for (const c of prefs) {
    const s = byId.get(c.id)!.status;
    got += c.weight * (s === "met" ? 1 : s === "unknown" ? 0.4 : 0);
  }
  const score = totalWeight ? Math.round((100 * got) / totalWeight) : 100;
  const unknowns = active.filter((c) => byId.get(c.id)?.status === "unknown").length;
  let slackSum = 0, slackN = 0;
  for (const c of active) {
    const ck = c.check;
    const limit = ck.kind === "commute" ? ck.maxMinutes : ck.kind === "near" || ck.kind === "distance" ? ck.withinMiles : undefined;
    const r = byId.get(c.id)!;
    if (!limit || r.status !== "met" || r.value == null) continue;
    slackSum += Math.max(0, Math.min(1, (limit - r.value) / limit));
    slackN++;
  }
  const slack = slackN ? slackSum / slackN : 0;
  return { listing, receipts, misses, unverified, unchecked, score, slack, unknowns };
}

export function evaluate(listings: Listing[], ledger: Criterion[], intent: "buy" | "rent", ctx: Context = {}): Evaluated[] {
  return listings.map((l) => evaluateOne(l, ledger, intent, ctx));
}

/** Confirmed must-haves first, then fit score, then fewer unknowns, then newest listing. */
export function rank(rows: Evaluated[]): Evaluated[] {
  return [...rows].sort((a, b) =>
    a.unverified.length - b.unverified.length ||
    b.score - a.score ||
    b.slack - a.slack ||
    a.unknowns - b.unknowns ||
    // At equal fit, listed homes first: they're the ones you can act on today.
    Number(!!a.listing.offMarket) - Number(!!b.listing.offMarket) ||
    // Then a home before bare land ("Lots 29 & 30"): someone who asked only for land sees only land anyway.
    Number(a.listing.propertyType === "Land") - Number(b.listing.propertyType === "Land") ||
    (a.listing.daysOnMarket ?? 9999) - (b.listing.daysOnMarket ?? 9999),
  );
}
