import { config } from "../config.ts";
import { cached, DAY } from "../cache.ts";
import { RentCastError } from "./rentcast-error.ts";
import { rentcastFetch } from "./quota.ts";
import { areaParams, type Area, type Estimate, type Intent, type Listing, type Prefilter } from "./rentcast.ts";
import { sanitize, type PropertyRecord } from "./records.ts";

/**
 * Homes that aren't on the market, from public property records. One request
 * returns up to 500 records with features (garage, pool, stories) included, so
 * record criteria are free for these homes. Records change slowly: cached 30 days.
 */
const PAGE = 500;

export type PropertiesResult = { records: PropertyRecord[]; totalAvailable: number; truncated: boolean; fetchedAt: number };

export async function getProperties(area: Area, pre: Prefilter, maxPages = config.recordPages): Promise<PropertiesResult> {
  const params = areaParams(area, new URLSearchParams({ limit: String(PAGE) }));
  if (pre.bedroomsMin != null) params.set("bedrooms", `${pre.bedroomsMin}:*`);
  if (pre.propertyTypes?.length) params.set("propertyType", pre.propertyTypes.join("|"));
  for (const [k, [lo, hi] = [undefined, undefined]] of Object.entries(pre.ranges ?? {})) {
    if (lo != null || hi != null) params.set(k, `${lo ?? "*"}:${hi ?? "*"}`);
  }
  params.set("includeTotalCount", "true");
  return cached("properties", `${params}|p${maxPages}`, 30 * DAY, async () => {
    const all: PropertyRecord[] = [];
    let total = 0;
    for (let page = 0; page < maxPages; page++) {
      params.set("offset", String(page * PAGE));
      const res = await rentcastFetch(`/properties?${params}`);
      if (res.status === 404) break;
      if (!res.ok) throw new RentCastError(`RentCast ${res.status}`, res.status);
      const rows = (await res.json()) as unknown[];
      if (page === 0) total = Number(res.headers.get("X-Total-Count")) || rows.length;
      all.push(...rows.map(sanitize));
      if (rows.length < PAGE || all.length >= total) break;
    }
    const unique = [...new Map(all.map((r) => [r.id, r])).values()];
    return {
      records: unique.filter((r) => r.latitude != null && r.longitude != null),
      totalAvailable: Math.max(total, unique.length),
      truncated: unique.length < total,
      fetchedAt: Date.now(),
    };
  });
}

/** A property record shaped like a listing, so every check runs on it unchanged. */
export function recordToHome(r: PropertyRecord): Listing {
  return {
    id: r.id,
    formattedAddress: r.formattedAddress ?? r.id,
    addressLine1: r.addressLine1, addressLine2: r.addressLine2,
    city: r.city, state: r.state, zipCode: r.zipCode, county: r.county,
    latitude: r.latitude, longitude: r.longitude,
    propertyType: r.propertyType, bedrooms: r.bedrooms, bathrooms: r.bathrooms,
    squareFootage: r.squareFootage, lotSize: r.lotSize, yearBuilt: r.yearBuilt,
    hoa: r.hoa,
    status: "Off market",
    offMarket: true,
    lastSalePrice: r.lastSalePrice,
    lastSaleDate: r.lastSaleDate,
  };
}

/** RentCast's automated value (buy) or long-term rent (rent) estimate. One request per home, cached 30 days. */
export async function getEstimate(home: Listing, intent: Intent): Promise<Estimate | null> {
  return cached("estimate", `${intent}:${home.id}`, 30 * DAY, async () => {
    const p = new URLSearchParams({ address: home.formattedAddress, compCount: "10" });
    if (home.propertyType && !(intent === "rent" && home.propertyType === "Land")) p.set("propertyType", home.propertyType);
    if (home.bedrooms != null) p.set("bedrooms", String(home.bedrooms));
    if (home.bathrooms != null) p.set("bathrooms", String(home.bathrooms));
    if (home.squareFootage != null) p.set("squareFootage", String(home.squareFootage));
    const res = await rentcastFetch(`${intent === "buy" ? "/avm/value" : "/avm/rent/long-term"}?${p}`, { timeoutMs: 15_000 });
    if (res.status === 404) return null;
    if (!res.ok) throw new RentCastError(`RentCast ${res.status}`, res.status);
    const j = (await res.json()) as { price?: number; priceRangeLow?: number; priceRangeHigh?: number; rent?: number; rentRangeLow?: number; rentRangeHigh?: number };
    const value = intent === "buy" ? j.price : j.rent;
    if (!value) return null;
    return { value: Math.round(value), low: intent === "buy" ? j.priceRangeLow : j.rentRangeLow, high: intent === "buy" ? j.priceRangeHigh : j.rentRangeHigh };
  });
}
