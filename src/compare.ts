import { z } from "zod";
import { withTimeout } from "./cache.ts";
import { recallHome, type Seen } from "./details.ts";
import type { Intent, Listing } from "./data/rentcast.ts";
import { getRecord, latestPropertyTax, type PropertyRecord } from "./data/records.ts";
import { recordToHome } from "./data/properties.ts";
import { floodStatus, type FloodStatus } from "./data/flood.ts";
import { nearestBusyRoad, type RoadDistance } from "./data/roads.ts";
import { describeDistricts, districtsAt, type District } from "./data/districts.ts";
import { nearestPlaces, PLACE_CATEGORIES, type NearestPlace, type PlaceCategory } from "./data/places.ts";
import { photoUrls } from "./data/imagery.ts";
import { portalLinks } from "./data/links.ts";
import { money, type Status } from "./engine/evaluate.ts";
import { isActive, type Criterion } from "./engine/ledger.ts";
import { plausibleSize, priceContextText } from "./engine/pricing.ts";
import { fmtMiles, M_PER_FOOT, M_PER_MILE } from "./geo.ts";
import type { Anchor, HomeCard } from "./search.ts";

/**
 * Two to four homes side by side: the basics, each of the user's criteria (the
 * receipts their latest search showed), public-record features and surroundings.
 * Homes from a recent search cost nothing; a public record not yet looked up is
 * one RentCast request (cached 30 days).
 */
export const CompareInput = {
  ids: z.array(z.string().min(5).max(200)).min(2).max(4).describe("2-4 home ids from search_homes results"),
  intent: z.enum(["buy", "rent"]).default("buy"),
};
const CompareObject = z.object(CompareInput);
export type CompareArgs = z.infer<typeof CompareObject>;

export type Cell = { text: string; status?: Status; best?: boolean };
export type CompareRow = { label: string; cells: Cell[]; differs: boolean };
export type CompareSection = { title: string; rows: CompareRow[] };

export type Comparison = {
  view: "compare";
  intent: Intent;
  /** One per compared home, as cards so the widget can map them. */
  homes: HomeCard[];
  sections: CompareSection[];
  anchors: Anchor[];
  notes: string[];
  error?: string;
};

export type Home = { id: string; listing?: Listing; seen?: Seen; record: PropertyRecord | null; around: Around };
type Around = { flood?: FloodStatus; road?: RoadDistance; districts?: District[]; places: Map<PlaceCategory, NearestPlace> };

const NEARBY: PlaceCategory[] = ["grocery", "park", "school", "rail_station"];
const NO_ROAD = 1e9;
// Areas are measured to their mapped outline, so 0 means the home sits inside it.
const dist = (m: number) => (m < 1 ? "Inside its mapped outline" : m < 0.2 * M_PER_MILE ? `${Math.round(m / M_PER_FOOT).toLocaleString()} ft` : fmtMiles(m));
/** Condo and apartment listings carry the whole building's lot. */
const SHARED_LOT = new Set(["Condo", "Apartment"]);

async function lookAround(l: Listing | undefined): Promise<Around> {
  const out: Around = { places: new Map() };
  if (l?.latitude == null || l.longitude == null) return out;
  const p = [{ lat: l.latitude, lng: l.longitude }];
  // Bounded: whatever isn't ready in time is left out, not guessed.
  const [places, flood, road, districts] = await Promise.all([
    withTimeout(Promise.all(NEARBY.map((c) => nearestPlaces(p, c, 2 * M_PER_MILE).then((r) => [c, r[0] ?? null] as const))), 8000, "places").catch(() => null),
    withTimeout(floodStatus(p), 8000, "flood").then((r) => r[0]).catch(() => undefined),
    withTimeout(nearestBusyRoad(p, 1600), 8000, "roads").then((r) => r[0]).catch(() => undefined),
    withTimeout(districtsAt(p), 8000, "school districts").then((r) => r[0]).catch(() => undefined),
  ]);
  out.districts = districts;
  if (places) for (const [c, r] of places) out.places.set(c, r);
  out.flood = flood;
  out.road = road;
  return out;
}

async function load(intent: Intent, id: string): Promise<Home> {
  const { home, seen } = recallHome(intent, id);
  let record: PropertyRecord | null = null;
  try {
    record = await getRecord(id);
  } catch (err) {
    console.error("compare record lookup failed:", err instanceof Error ? err.message : err);
  }
  const listing = home ?? (record ? recordToHome(record) : undefined);
  return { id, listing, seen, record, around: await lookAround(listing) };
}

const addr = (l: Listing) => (l.addressLine1 ? [l.addressLine1, l.addressLine2].filter(Boolean).join(", ") : l.formattedAddress);

function cardOf(h: Home): HomeCard {
  const l = h.listing!;
  return {
    id: l.id, address: addr(l), city: l.city, state: l.state, zipCode: l.zipCode,
    latitude: l.latitude, longitude: l.longitude, price: l.price, bedrooms: l.bedrooms, bathrooms: l.bathrooms,
    squareFootage: l.squareFootage, lotSize: l.lotSize, yearBuilt: l.yearBuilt, propertyType: l.propertyType,
    hoaFee: l.hoa?.fee, daysOnMarket: l.daysOnMarket, offMarket: l.offMarket, estimate: l.estimate,
    fit: 0, receipts: h.seen?.receipts ?? [], links: portalLinks(l),
    photos: l.latitude != null && l.longitude != null ? photoUrls(l.latitude, l.longitude, l.yearBuilt) : undefined,
    priceContext: h.seen?.priceContext,
  };
}

/** A row of plain values; `best` marks the lowest (dir 1) or highest (dir -1) when values differ. */
function numRow(label: string, homes: Home[], val: (h: Home) => number | undefined, fmt: (v: number, h: Home) => string, dir?: 1 | -1): CompareRow {
  const vals = homes.map(val);
  const known = vals.filter((v): v is number => v != null);
  const target = dir && known.length > 1 && new Set(known).size > 1 ? (dir === 1 ? Math.min(...known) : Math.max(...known)) : undefined;
  return {
    label,
    cells: vals.map((v, i) => (v == null ? { text: "—" } : { text: fmt(v, homes[i]!), best: v === target || undefined })),
    differs: new Set(vals.map(String)).size > 1,
  };
}

function textRow(label: string, homes: Home[], val: (h: Home) => Cell | string | undefined): CompareRow {
  const cells = homes.map((h) => { const v = val(h); return v == null ? { text: "—" } : typeof v === "string" ? { text: v } : v; });
  return { label, cells, differs: new Set(cells.map((c) => c.text)).size > 1 };
}

const feature = (rec: PropertyRecord | null, yes: (f: NonNullable<PropertyRecord["features"]>) => string | undefined, none: string, has: (f: NonNullable<PropertyRecord["features"]>) => boolean | undefined): string | undefined => {
  if (!rec) return "No record";
  const f = rec.features;
  if (!f) return "Not on record";
  const v = has(f);
  // Records list these when present and rarely say "no", so absent means none on record.
  return v ? yes(f) : none;
};

/** The homes side by side: one section per kind of fact, one row per fact, one cell per home. */
export function buildComparison(intent: Intent, homes: Home[], notes: string[] = []): Comparison {
  const price = (v: number) => (intent === "rent" ? `$${v.toLocaleString()}/mo` : money(v));
  const sections: CompareSection[] = [
    { title: "The basics", rows: basics(homes, price) },
    { title: "Price context", rows: priceContext(homes, intent, price) },
    { title: "Your criteria", rows: criteria(homes) },
    { title: "Public record", rows: homes.some((h) => h.record) ? publicRecord(homes) : [] },
    { title: "Surroundings", rows: surroundings(homes) },
  ];
  // A row nobody has a value for says nothing, and neither does a section with no rows left.
  for (const s of sections) s.rows = s.rows.filter((r) => r.cells.some((c) => c.text !== "—"));
  const anchors = homes.find((h) => h.seen?.anchors.length)?.seen?.anchors ?? [];
  return { view: "compare", intent, homes: homes.map(cardOf), sections: sections.filter((s) => s.rows.length), anchors, notes };
}

type Price = (v: number) => string;

function basics(homes: Home[], price: Price): CompareRow[] {
  const rows = [
    textRow("Price", homes, (h) => {
      const l = h.listing!;
      if (!l.offMarket) return l.price ? price(l.price) : undefined;
      return l.estimate ? `Est. ${price(l.estimate.value)} (not listed)` : "Not on the market";
    }),
    numRow("Bedrooms", homes, (h) => h.listing!.bedrooms, (v) => `${v}`, -1),
    numRow("Bathrooms", homes, (h) => h.listing!.bathrooms, (v) => `${v}`, -1),
    numRow("Size", homes, (h) => (plausibleSize(h.listing!) ? h.listing!.squareFootage : undefined), (v) => `${v.toLocaleString()} sqft`, -1),
    numRow("Lot", homes, (h) => (SHARED_LOT.has(h.listing!.propertyType ?? "") ? undefined : h.listing!.lotSize), (v) => `${v.toLocaleString()} sqft`, -1),
    numRow("Built", homes, (h) => h.listing!.yearBuilt, (v) => `${v}`, -1),
    textRow("Type", homes, (h) => h.listing!.propertyType),
    numRow("HOA", homes, (h) => h.listing!.hoa?.fee, (v) => `$${v.toLocaleString()}/mo`, 1),
    numRow("Property tax", homes, (h) => latestTax(h.record), (v) => `$${Math.round(v).toLocaleString()}/yr`, 1),
    textRow("Last sold", homes, (h) => {
      const p = h.record?.lastSalePrice ?? h.listing!.lastSalePrice, d = h.record?.lastSaleDate ?? h.listing!.lastSaleDate;
      return p && d ? `${money(p)} (${d.slice(0, 4)})` : undefined;
    }),
  ];
  // The lowest price is the best one, but only between listed homes with an asking price: an estimate never wins.
  const asks = homes.map((h) => (!h.listing!.offMarket ? h.listing!.price : undefined));
  const known = asks.filter((v): v is number => v != null);
  if (known.length > 1 && new Set(known).size > 1) rows[0]!.cells.forEach((c, i) => { if (asks[i] === Math.min(...known)) c.best = true; });
  return rows;
}

/** How each asking price sits among the other listings in the search that showed the home. */
function priceContext(homes: Home[], intent: Intent, price: Price): CompareRow[] {
  return [
    numRow("Price per sqft", homes, (h) => h.seen?.priceContext?.ppsf, (v) => (intent === "rent" ? `$${v.toFixed(2)}/sqft` : `$${v.toLocaleString()}/sqft`), 1),
    textRow("vs similar listings", homes, (h) => {
      const x = h.seen?.priceContext;
      if (x?.pctVsMedian == null) return undefined;
      if (x.suspect) return "Size or price looks off";
      return `${Math.abs(x.pctVsMedian) < 3 ? "About the median" : `${Math.abs(x.pctVsMedian)}% ${x.pctVsMedian < 0 ? "below" : "above"} median`} for ${x.peer}`;
    }),
    numRow("Days on market", homes, (h) => (h.listing!.offMarket ? undefined : h.listing!.daysOnMarket), (v) => `${v}`),
    textRow("Earlier listing", homes, (h) => {
      const p = h.seen?.priceContext?.previous;
      return p ? `${price(p.price)} (${new Date(p.date).toLocaleString("en-US", { month: "short", year: "numeric", timeZone: "UTC" })}${p.days ? `, ${p.days} days` : ""})` : undefined;
    }),
  ];
}

/** The user's criteria as their latest search checked them: every criterion any of the homes was checked against, in ledger order. */
function criteria(homes: Home[]): CompareRow[] {
  const ledger = new Map<string, Criterion>();
  for (const h of homes) for (const c of h.seen?.ledger ?? []) if (isActive(c) && !ledger.has(c.id)) ledger.set(c.id, c);
  return [...ledger.values()].map((c) => textRow(`${c.label}${c.mode === "filter" ? "" : " (nice)"}`, homes, (h) => {
    // A home that wasn't checked is unknown, never a pass.
    if (!h.seen) return { text: "Not in a recent search", status: "unknown" };
    const r = h.seen.receipts.find((x) => x.criterionId === c.id);
    return r ? { text: r.evidence, status: r.status } : { text: "Not checked in this home's search", status: "unknown" };
  }));
}

function publicRecord(homes: Home[]): CompareRow[] {
  return [
    textRow("Garage", homes, (h) => feature(h.record, (f) => `Yes${f.garageSpaces ? `, ${f.garageSpaces} space${f.garageSpaces === 1 ? "" : "s"}` : ""}`, "None on record", (f) => f.garage ?? (f.garageSpaces ? true : undefined))),
    textRow("Pool", homes, (h) => feature(h.record, (f) => `Yes${f.poolType ? ` (${f.poolType.toLowerCase()})` : ""}`, "None on record", (f) => f.pool)),
    textRow("Fireplace", homes, (h) => feature(h.record, () => "Yes", "None on record", (f) => f.fireplace)),
    textRow("Cooling", homes, (h) => h.record?.features?.cooling ? h.record.features.coolingType ?? "Yes" : h.record?.features?.cooling === false ? "None" : undefined),
    textRow("Heating", homes, (h) => h.record?.features?.heating ? h.record.features.heatingType ?? "Yes" : undefined),
    numRow("Stories", homes, (h) => h.record?.features?.floorCount, (v) => `${v}`),
    textRow("Style", homes, (h) => h.record?.features?.architectureType),
    textRow("Exterior", homes, (h) => h.record?.features?.exteriorType),
    textRow("Roof", homes, (h) => h.record?.features?.roofType),
    textRow("View", homes, (h) => h.record?.features?.viewType),
  ];
}

function surroundings(homes: Home[]): CompareRow[] {
  return [
    textRow("Flood zone", homes, (h) => {
      const f = h.around.flood;
      if (!f) return undefined;
      return f.kind === "high" ? { text: `High risk (zone ${f.zone})`, status: "missed" } : f.kind === "moderate" ? `Moderate (zone ${f.zone})` : f.kind === "minimal" ? "Minimal" : "Not mapped";
    }),
    // No major road within a mile is the quietest case, so it sorts as farthest.
    numRow("Major road", homes, (h) => (h.around.road === null ? NO_ROAD : h.around.road?.meters),
      (v, h) => (v === NO_ROAD ? "None within a mile" : `${dist(v)} (${h.around.road!.name || h.around.road!.kind})`), -1),
    textRow("School district", homes, (h) => (h.around.districts?.length ? describeDistricts(h.around.districts) : undefined)),
    ...NEARBY.map((c) => numRow(`Nearest ${PLACE_CATEGORIES[c].label}`, homes, (h) => h.around.places.get(c)?.meters, (v, h) => `${dist(v)}, ${h.around.places.get(c)!.name}`, 1)),
  ];
}

function latestTax(rec: PropertyRecord | null): number | undefined {
  return latestPropertyTax(rec)?.total;
}

export async function compareHomes({ ids, intent }: CompareArgs): Promise<Comparison> {
  const notes: string[] = [];
  const unique = [...new Set(ids)];
  const homes = await Promise.all(unique.map((id) => load(intent, id)));
  const missing = homes.filter((h) => !h.listing).map((h) => h.id);
  const found = homes.filter((h) => h.listing);
  if (found.length < 2) {
    return { view: "compare", intent, homes: [], sections: [], anchors: [], notes, error: `Couldn't find ${missing.length ? missing.join(", ") : "enough homes"}. Use 2-4 ids from the latest search results.` };
  }
  if (missing.length) notes.push(`Left out ${missing.join(", ")}: no home with that id.`);
  if (found.some((h) => !h.seen)) notes.push("Some homes weren't in a recent search, so their criteria rows are unknown; run a search that includes them.");
  if (found.some((h) => !h.record)) notes.push("No public record for some homes, so their garage, pool and other features are unknown.");
  return buildComparison(intent, found, notes);
}

export function compareText(c: Comparison): string {
  if (c.error) return c.error;
  const name = (i: number) => `${String.fromCharCode(65 + i)}`;
  const lines = [`Comparing ${c.homes.length} homes:`, ...c.homes.map((h, i) => `${name(i)}. ${h.address}${h.city ? `, ${h.city}` : ""} (id ${h.id})`)];
  for (const s of c.sections) {
    lines.push(`${s.title}:`);
    for (const r of s.rows) lines.push(`- ${r.label}${r.differs ? "" : " (same)"}: ${r.cells.map((x, i) => `${name(i)} ${x.status ? `[${x.status}] ` : ""}${x.text}`).join(" | ")}`);
  }
  for (const h of c.homes) {
    const t = h.priceContext && priceContextText(h.priceContext, c.intent);
    if (t) lines.push(`Price context ${name(c.homes.indexOf(h))}: ${t}`);
  }
  if (c.notes.length) lines.push(`Notes: ${c.notes.join(" ")}`);
  lines.push("REPLY STYLE: the user sees these side by side in the HomesCafe widget. Reply in a few sentences with the differences that matter for their criteria (the rows not marked same), framed as trade-offs. Don't rebuild the table. Don't pick a winner unless asked, and then say what it depends on. Anything shown as — or unknown is unknown; don't fill it in. Price context is a comparison with other listings, not an appraisal.");
  return lines.join("\n");
}
