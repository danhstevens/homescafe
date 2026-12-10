import { z } from "zod";
import { cacheGet, cachePut, DAY } from "./cache.ts";
import type { Intent, Listing } from "./data/rentcast.ts";
import { getRecord, type PropertyRecord } from "./data/records.ts";
import { recordToHome } from "./data/properties.ts";
import { floodStatus } from "./data/flood.ts";
import { nearestBusyRoad } from "./data/roads.ts";
import { describeDistricts, districtsAt } from "./data/districts.ts";
import { nearestPlaces, PLACE_CATEGORIES, type PlaceCategory } from "./data/places.ts";
import { photoUrls, type Photos } from "./data/imagery.ts";
import { portalLinks } from "./data/links.ts";
import { describeField, money } from "./engine/evaluate.ts";
import { fmtMiles, M_PER_FOOT, M_PER_MILE } from "./geo.ts";
import { withTimeout } from "./cache.ts";
import type { Receipt } from "./engine/evaluate.ts";
import type { Criterion } from "./engine/ledger.ts";
import type { PriceContext } from "./engine/pricing.ts";
import type { Anchor } from "./search.ts";

/**
 * Everything we know about one home, for "tell me more about this one".
 * Homes from a recent search are cached by id, so this costs nothing for them;
 * the public record is one RentCast request (cached 30 days) if we don't have it.
 */
export const DetailsInput = {
  id: z.string().min(5).max(200).describe("The home's id from search_homes results"),
  intent: z.enum(["buy", "rent"]).default("buy"),
};
const DetailsObject = z.object(DetailsInput);
export type DetailsArgs = z.infer<typeof DetailsObject>;

export type HomeDetails = {
  view: "details";
  id: string;
  address: string;
  status: string;
  price?: number;
  estimate?: Listing["estimate"];
  facts: string[];
  features: string[];
  sale: string[];
  surroundings: string[];
  photos?: Photos;
  links: { label: string; href: string }[];
  notes: string[];
  error?: string;
};

const homeKey = (intent: Intent, id: string) => `${intent}:${id}`;

/** Called by search for every home it shows, so details can find them without a request. */
export function rememberHome(intent: Intent, l: Listing) {
  cachePut("home", homeKey(intent, l.id), l, 7 * DAY);
}

/** What the latest search that showed a home said about it, so a comparison shows the same receipts. */
export type Seen = { receipts: Receipt[]; ledger: Criterion[]; anchors: Anchor[]; priceContext?: PriceContext; searchedAt: number };

export function rememberSeen(intent: Intent, id: string, s: Seen) {
  cachePut("seen", homeKey(intent, id), s, 7 * DAY);
}

export function recallHome(intent: Intent, id: string): { home?: Listing; seen?: Seen } {
  return { home: cacheGet<Listing>("home", homeKey(intent, id))?.value, seen: cacheGet<Seen>("seen", homeKey(intent, id))?.value };
}

const dist = (m: number) => (m < 0.2 * M_PER_MILE ? `${Math.round(m / M_PER_FOOT).toLocaleString()} ft` : fmtMiles(m));

const NEARBY: PlaceCategory[] = ["grocery", "park", "school", "playground", "cafe", "rail_station", "trailhead", "hospital"];

export async function homeDetails({ id, intent }: DetailsArgs): Promise<HomeDetails> {
  const notes: string[] = [];
  let home = cacheGet<Listing>("home", homeKey(intent, id))?.value;
  let record: PropertyRecord | null = null;
  try {
    record = await getRecord(id);
  } catch (err) {
    notes.push("Public record lookup failed; features may be incomplete.");
    console.error("details record lookup failed:", err instanceof Error ? err.message : err);
  }
  if (!home && record) {
    home = recordToHome(record);
    notes.push("This home wasn't in a recent search, so listing details (asking price, days on market) aren't loaded; showing the public record.");
  }
  if (!home) {
    return { view: "details", id, address: id, status: "Unknown", facts: [], features: [], sale: [], surroundings: [], links: [], notes, error: "No home with that id. Use an id from the latest search results." };
  }

  const status = home.offMarket ? "Not on the market" : intent === "rent" ? "For rent" : "For sale";
  const f = record?.features ?? {};
  const facts = [
    home.propertyType,
    home.bedrooms != null && `${home.bedrooms} bed`,
    home.bathrooms != null && `${home.bathrooms} bath`,
    home.squareFootage && `${home.squareFootage.toLocaleString()} sqft`,
    home.lotSize && `${home.lotSize.toLocaleString()} sqft lot`,
    home.yearBuilt && `built ${home.yearBuilt}`,
    f.floorCount && `${f.floorCount} ${f.floorCount === 1 ? "story" : "stories"}`,
    home.hoa?.fee && `HOA $${home.hoa.fee}/mo`,
  ].filter(Boolean) as string[];

  const features = record ? [
    f.garage != null || f.garageSpaces != null ? (f.garage === false ? "No garage" : `Garage${f.garageSpaces ? `, ${f.garageSpaces} spaces` : ""}${f.garageType ? ` (${f.garageType.toLowerCase()})` : ""}`) : null,
    f.pool != null && (f.pool ? `Pool${f.poolType ? ` (${f.poolType.toLowerCase()})` : ""}` : "No pool"),
    f.fireplace != null && (f.fireplace ? `Fireplace${f.fireplaceType ? ` (${f.fireplaceType.toLowerCase()})` : ""}` : "No fireplace"),
    f.cooling != null && (f.cooling ? `Cooling: ${f.coolingType ?? "type not stated"}` : "No cooling on record"),
    f.heating != null && (f.heating ? `Heating: ${f.heatingType ?? "type not stated"}` : "No heating on record"),
    f.architectureType && `Style: ${f.architectureType}`,
    f.exteriorType && `Exterior: ${f.exteriorType}`,
    f.roofType && `Roof: ${f.roofType}`,
    f.foundationType && `Foundation: ${f.foundationType}`,
    f.viewType && `View: ${f.viewType}`,
    record.subdivision && `Subdivision: ${record.subdivision}`,
    record.zoning && `Zoning: ${record.zoning}`,
  ].filter(Boolean) as string[] : [];
  if (!record) notes.push("No public property record found, so features like garage and pool are unknown.");

  const sale: string[] = [];
  if (!home.offMarket && home.price) sale.push(`Asking ${describeField("price", home.price, intent)}${home.daysOnMarket != null ? `, ${home.daysOnMarket} days on market` : ""}${home.listedDate ? ` (listed ${home.listedDate.slice(0, 10)})` : ""}`);
  if (home.estimate) sale.push(`Automated ${intent === "buy" ? "value" : "rent"} estimate ${describeField("price", home.estimate.value, intent)}${home.estimate.low && home.estimate.high ? ` (range ${describeField("price", home.estimate.low, intent)} to ${describeField("price", home.estimate.high, intent)})` : ""}; not an asking price`);
  const lastSalePrice = record?.lastSalePrice ?? home.lastSalePrice;
  const lastSaleDate = record?.lastSaleDate ?? home.lastSaleDate;
  if (lastSalePrice && lastSaleDate) sale.push(`Last sold for ${money(lastSalePrice)} on ${lastSaleDate.slice(0, 10)} (public record)`);
  const latest = <T extends { year: number }>(o?: Record<string, T>) => o && Object.values(o).sort((a, b) => b.year - a.year)[0];
  const tax = latest(record?.propertyTaxes);
  const assess = latest(record?.taxAssessments);
  if (tax?.total) sale.push(`Property tax $${Math.round(tax.total).toLocaleString()} in ${tax.year}`);
  if (assess?.value) sale.push(`Assessed at ${money(assess.value)} in ${assess.year} (assessed value, often below market)`);
  const listings = Object.values(home.history ?? {}).filter((h) => h.listedDate).sort((a, b) => (a.listedDate! < b.listedDate! ? 1 : -1));
  if (listings.length > 1) sale.push(`Listed ${listings.length} times since ${listings.at(-1)!.listedDate!.slice(0, 4)}: ${listings.slice(0, 4).map((h) => `${h.listedDate!.slice(0, 10)} at ${h.price ? money(h.price) : "?"}${h.removedDate ? ` (off ${h.removedDate.slice(0, 10)})` : ""}`).join("; ")}`);

  const surroundings: string[] = [];
  if (home.latitude != null && home.longitude != null) {
    const p = [{ lat: home.latitude, lng: home.longitude }];
    // Each lookup is bounded; whatever isn't ready in time is left out, not guessed.
    const [places, flood, road, districts] = await Promise.all([
      withTimeout(Promise.all(NEARBY.map((c) => nearestPlaces(p, c, 2 * M_PER_MILE).then((r) => [c, r[0]] as const))), 8000, "places").catch(() => null),
      withTimeout(floodStatus(p), 8000, "flood").then((r) => r[0]).catch(() => undefined),
      withTimeout(nearestBusyRoad(p, 1600), 8000, "roads").then((r) => r[0]).catch(() => undefined),
      withTimeout(districtsAt(p), 8000, "school districts").then((r) => r[0]).catch(() => undefined),
    ]);
    if (districts?.length) surroundings.push(`School district: ${describeDistricts(districts)} (Census Bureau boundary; the district serving the address, not a school's attendance zone)`);
    if (flood) surroundings.push(flood.kind === "high" ? `In FEMA high-risk flood zone ${flood.zone}` : flood.kind === "moderate" ? `FEMA zone ${flood.zone}, moderate flood risk` : flood.kind === "minimal" ? "Outside FEMA-mapped flood zones" : "Not covered by FEMA's digital flood maps");
    if (road !== undefined) surroundings.push(road ? `Nearest major road: ${road.name || road.kind}, ${dist(road.meters)}` : "No major road within a mile");
    if (places) {
      for (const [c, r] of places) {
        const label = PLACE_CATEGORIES[c].label;
        if (r) surroundings.push(`${label[0]!.toUpperCase()}${label.slice(1)}: ${r.name}, ${dist(r.meters)}`);
      }
    } else notes.push("Nearby places are still loading for this area; ask again in a minute.");
  }

  return {
    view: "details", id: home.id,
    address: home.formattedAddress,
    status, price: home.offMarket ? undefined : home.price, estimate: home.estimate,
    facts, features, sale, surroundings,
    photos: home.latitude != null && home.longitude != null ? photoUrls(home.latitude, home.longitude, home.yearBuilt) : undefined,
    links: portalLinks(home),
    notes,
  };
}

/** ChatGPT otherwise adds its own listing card from the web, whose photos can't load here. */
export const DETAILS_REPLY_STYLE = "REPLY STYLE: the user sees this home in the HomesCafe widget, with its photos, map and these facts. Reply in a few sentences on what matters for their criteria. Don't add a listing card, photo gallery or listing details from the web (MLS number, listing date, agent): listing photos aren't licensed here, and the widget links to the listing for the user to open.";

export function detailsText(d: HomeDetails): string {
  if (d.error) return d.error;
  const sec = (title: string, items: string[]) => (items.length ? [`${title}:`, ...items.map((s) => `- ${s}`)] : []);
  return [
    `${d.address} (${d.status})`,
    d.facts.join(", "),
    ...sec("Price and history", d.sale),
    ...sec("Features (public record)", d.features),
    ...sec("Surroundings (OpenStreetMap, FEMA, Census; straight-line distances)", d.surroundings),
    ...sec("Notes", d.notes),
    "Only state what's listed here; anything not listed is unknown.",
    DETAILS_REPLY_STYLE,
  ].join("\n");
}
