import { z } from "zod";
import { getListings, RentCastError, type Area, type Intent, type Listing, type Prefilter } from "./data/rentcast.ts";
import { CriterionInput, normalizeLedger, type Criterion } from "./engine/ledger.ts";
import { evaluate, rank, type Evaluated, type Receipt } from "./engine/evaluate.ts";
import { portalLinks } from "./data/links.ts";

export const AreaInput = z.object({
  city: z.string().max(60).optional(),
  state: z.string().length(2).optional().describe("2-letter state code"),
  zipCode: z.string().regex(/^\d{5}$/).optional(),
  latitude: z.number().min(18).max(72).optional(),
  longitude: z.number().min(-180).max(-60).optional(),
  radiusMiles: z.number().min(0.5).max(50).optional(),
}).describe("One of: city + state, zipCode, or latitude + longitude + radiusMiles. US only.");

export const SearchInput = {
  area: AreaInput,
  intent: z.enum(["buy", "rent"]).default("buy"),
  criteria: z.array(CriterionInput).max(25).default([]),
};
const SearchInputObject = z.object(SearchInput);
export type SearchArgs = z.infer<typeof SearchInputObject>;

export function toArea(a: z.infer<typeof AreaInput>): Area {
  if (a.latitude != null && a.longitude != null) {
    return { kind: "radius", latitude: a.latitude, longitude: a.longitude, radiusMiles: a.radiusMiles ?? 5 };
  }
  if (a.zipCode) return { kind: "zip", zipCode: a.zipCode };
  if (a.city && a.state) return { kind: "city", city: a.city.trim(), state: a.state.toUpperCase() };
  throw new UserError("Give an area: city and state, a ZIP code, or a point with a radius.");
}

export class UserError extends Error {}

function areaLabel(a: Area): string {
  switch (a.kind) {
    case "city": return `${a.city}, ${a.state}`;
    case "zip": return `ZIP ${a.zipCode}`;
    case "radius": return `${a.radiusMiles} mi around ${a.latitude.toFixed(3)}, ${a.longitude.toFixed(3)}`;
  }
}

/**
 * Loose prefilter for RentCast so one request covers the user's filters plus
 * a margin (for near misses and relaxations later). Only hard filters loosen it.
 */
function prefilterFor(ledger: Criterion[]): Prefilter {
  const pre: Prefilter = {};
  for (const c of ledger) {
    if (c.mode !== "filter" || c.check.kind !== "field" || typeof c.check.value !== "number") continue;
    const { field, op, value } = c.check;
    if (field === "price" && op === "<=") pre.priceMax = Math.round(value * 1.2);
    if (field === "price" && op === ">=") pre.priceMin = Math.round(value * 0.8);
    if (field === "bedrooms" && op === ">=") pre.bedroomsMin = Math.max(0, value - 1);
  }
  return pre;
}

export type HomeCard = {
  id: string;
  address: string;
  city?: string;
  state?: string;
  zipCode?: string;
  latitude?: number;
  longitude?: number;
  price?: number;
  bedrooms?: number;
  bathrooms?: number;
  squareFootage?: number;
  lotSize?: number;
  yearBuilt?: number;
  propertyType?: string;
  hoaFee?: number;
  daysOnMarket?: number;
  listingType?: string;
  fit: number;
  receipts: Receipt[];
  links: { label: string; href: string }[];
};

export type SearchResult = {
  view: "results";
  intent: Intent;
  areaLabel: string;
  ledger: Criterion[];
  totals: { inArea: number; matches: number };
  results: HomeCard[];
  source: { listingsFetchedAt: number; truncated: boolean; totalAvailable: number };
  error?: string;
};

function toCard(e: Evaluated): HomeCard {
  const l: Listing = e.listing;
  return {
    id: l.id,
    address: l.addressLine1 ? [l.addressLine1, l.addressLine2].filter(Boolean).join(", ") : l.formattedAddress,
    city: l.city, state: l.state, zipCode: l.zipCode,
    latitude: l.latitude, longitude: l.longitude,
    price: l.price, bedrooms: l.bedrooms, bathrooms: l.bathrooms,
    squareFootage: l.squareFootage, lotSize: l.lotSize, yearBuilt: l.yearBuilt,
    propertyType: l.propertyType, hoaFee: l.hoa?.fee, daysOnMarket: l.daysOnMarket, listingType: l.listingType,
    fit: e.score,
    receipts: e.receipts,
    links: portalLinks(l),
  };
}

const MAX_RESULTS = 25;

export async function runSearch(args: SearchArgs): Promise<SearchResult> {
  const area = toArea(args.area);
  const ledger = normalizeLedger(args.criteria);
  const { listings, fetchedAt, truncated, totalAvailable } = await getListings(args.intent, area, prefilterFor(ledger));
  return buildResult(listings, ledger, args.intent, areaLabel(area), { listingsFetchedAt: fetchedAt, truncated, totalAvailable });
}

/** Pure: listings + ledger -> result. No I/O. */
export function buildResult(listings: Listing[], ledger: Criterion[], intent: Intent, label: string, source: SearchResult["source"]): SearchResult {
  const evaluated = evaluate(listings, ledger, intent);
  const matches = rank(evaluated.filter((e) => e.misses.length === 0));
  return {
    view: "results",
    intent,
    areaLabel: label,
    ledger,
    totals: { inArea: listings.length, matches: matches.length },
    results: matches.slice(0, MAX_RESULTS).map(toCard),
    source,
  };
}

/** Plain-text version so the model can answer follow-ups without the widget. */
export function summarize(r: SearchResult): string {
  const lines: string[] = [];
  const price = (n?: number) => (n == null ? "price n/a" : r.intent === "rent" ? `$${n.toLocaleString()}/mo` : `$${n.toLocaleString()}`);
  lines.push(`${r.totals.matches} of ${r.totals.inArea} active ${r.intent === "rent" ? "rentals" : "for-sale listings"} in ${r.areaLabel} pass every hard filter.`);
  lines.push("Criteria ledger as interpreted:");
  for (const c of r.ledger) {
    lines.push(`- [${c.tier}/${c.mode}] ${c.label}${c.note ? ` (${c.note})` : ""}`);
  }
  if (r.results.length) {
    lines.push(`Top ${Math.min(r.results.length, 10)} by fit:`);
    r.results.slice(0, 10).forEach((h, i) => {
      const facts = [price(h.price), h.bedrooms != null ? `${h.bedrooms}bd` : null, h.bathrooms != null ? `${h.bathrooms}ba` : null, h.squareFootage ? `${h.squareFootage.toLocaleString()} sqft` : null, h.yearBuilt ? `built ${h.yearBuilt}` : null]
        .filter(Boolean).join(", ");
      const missed = h.receipts.filter((x) => x.status === "missed").map((x) => r.ledger.find((c) => c.id === x.criterionId)?.label).filter(Boolean);
      lines.push(`${i + 1}. ${h.address}, ${h.city ?? ""} (id ${h.id}): ${facts}; fit ${h.fit}${missed.length ? `; misses preferences: ${missed.join(", ")}` : ""}`);
    });
  } else {
    lines.push("No homes pass every hard filter. Suggest relaxing one filter or turning it into a preference.");
  }
  if (r.source.truncated) lines.push(`Coverage: checked ${r.totals.inArea} of ${r.source.totalAvailable} active listings in this area. Narrow the area (ZIP or radius) for full coverage.`);
  return lines.join("\n");
}

export function errorResult(err: unknown, args: Partial<SearchArgs>): SearchResult {
  const msg = err instanceof UserError ? err.message
    : err instanceof RentCastError ? (err.status === 429 ? "The listings provider is rate-limiting us; try again in a minute." : `Listings provider error: ${err.message}`)
    : "Something went wrong running this search.";
  return {
    view: "results", intent: args.intent ?? "buy", areaLabel: "", ledger: [], totals: { inArea: 0, matches: 0 },
    results: [], source: { listingsFetchedAt: 0, truncated: false, totalAvailable: 0 }, error: msg,
  };
}
