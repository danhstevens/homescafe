import { config } from "../config.ts";
import { cached, cacheGet, cachePut, HOUR } from "../cache.ts";
import { RentCastError } from "./rentcast-error.ts";
import { rentcastFetch } from "./quota.ts";

/** Listing fields we use from RentCast (sale and long-term rental share a shape). */
export type Listing = {
  id: string;
  formattedAddress: string;
  addressLine1?: string;
  addressLine2?: string | null;
  city?: string;
  state?: string;
  zipCode?: string;
  county?: string;
  latitude?: number;
  longitude?: number;
  propertyType?: string;
  bedrooms?: number;
  bathrooms?: number;
  squareFootage?: number;
  lotSize?: number;
  yearBuilt?: number;
  hoa?: { fee?: number };
  status?: string;
  price?: number;
  listingType?: string;
  listedDate?: string;
  lastSeenDate?: string;
  daysOnMarket?: number;
  mlsName?: string;
  mlsNumber?: string;
  history?: Record<string, { event?: string; price?: number; listingType?: string; listedDate?: string; removedDate?: string | null; daysOnMarket?: number }>;
  /** Set for homes from property records that aren't listed (market: "all"). */
  offMarket?: boolean;
  lastSalePrice?: number;
  lastSaleDate?: string;
  /** Automated value (buy) or rent (rent) estimate, for homes that aren't listed. */
  estimate?: Estimate;
};

export type Estimate = { value: number; low?: number; high?: number };

export type Intent = "buy" | "rent";

export type Area =
  | { kind: "city"; city: string; state: string }
  | { kind: "zip"; zipCode: string }
  | { kind: "radius"; latitude: number; longitude: number; radiusMiles: number };

/** Server-side prefilter sent to RentCast; deliberately looser than the user's filters. */
export type Prefilter = {
  priceMax?: number;
  priceMin?: number;
  bedroomsMin?: number;
  propertyTypes?: string[];
  /** Extra ranges, used only for property-record searches (market "all"). */
  ranges?: Partial<Record<"squareFootage" | "yearBuilt" | "lotSize" | "bathrooms", [number | undefined, number | undefined]>>;
};

export { RentCastError };

const PAGE = 500;

function range(min?: number, max?: number): string | undefined {
  if (min == null && max == null) return undefined;
  return `${min ?? "*"}:${max ?? "*"}`;
}

export function areaKey(area: Area): string {
  switch (area.kind) {
    case "city": return `city:${area.city.toLowerCase()},${area.state.toUpperCase()}`;
    case "zip": return `zip:${area.zipCode}`;
    case "radius": return `r:${area.latitude.toFixed(3)},${area.longitude.toFixed(3)},${area.radiusMiles}`;
  }
}

/** Area query params shared by listing and property-record searches. */
export function areaParams(area: Area, p: URLSearchParams): URLSearchParams {
  if (area.kind === "city") {
    // RentCast city/state are case-sensitive: "Denver", "CO".
    p.set("city", area.city.replace(/\b\w/g, (c) => c.toUpperCase()));
    p.set("state", area.state.toUpperCase());
  } else if (area.kind === "zip") {
    p.set("zipCode", area.zipCode);
  } else {
    p.set("latitude", String(area.latitude));
    p.set("longitude", String(area.longitude));
    p.set("radius", String(Math.min(area.radiusMiles, 100)));
  }
  return p;
}

function buildParams(area: Area, pre: Prefilter): URLSearchParams {
  const p = areaParams(area, new URLSearchParams({ status: "Active", limit: String(PAGE) }));
  const price = range(pre.priceMin, pre.priceMax);
  if (price) p.set("price", price);
  if (pre.bedroomsMin != null) p.set("bedrooms", `${pre.bedroomsMin}:*`);
  if (pre.propertyTypes?.length) p.set("propertyType", pre.propertyTypes.join("|"));
  return p;
}

async function fetchPage(intent: Intent, params: URLSearchParams): Promise<{ rows: Listing[]; total?: number }> {
  const path = intent === "buy" ? "/listings/sale" : "/listings/rental/long-term";
  const res = await rentcastFetch(`${path}?${params}`);
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new RentCastError(`RentCast ${res.status}: ${body.slice(0, 200)}`, res.status);
  }
  const data = (await res.json()) as unknown;
  if (!Array.isArray(data)) throw new RentCastError("RentCast returned an unexpected response");
  const total = Number(res.headers.get("X-Total-Count"));
  return { rows: data as Listing[], total: Number.isFinite(total) && total > 0 ? total : undefined };
}

export type ListingsResult = {
  listings: Listing[];
  fetchedAt: number;
  /** Active listings RentCast reports for the query; may exceed listings.length when capped. */
  totalAvailable: number;
  truncated: boolean;
};

/** True when listings fetched with `have` include every listing `need` asks for. */
function covers(have: Prefilter, need: Prefilter): boolean {
  return (have.priceMax == null || (need.priceMax != null && need.priceMax <= have.priceMax))
    && (have.priceMin == null || (need.priceMin != null && need.priceMin >= have.priceMin))
    && (have.bedroomsMin == null || (need.bedroomsMin != null && need.bedroomsMin >= have.bedroomsMin))
    && (!have.propertyTypes?.length || (need.propertyTypes?.length ? need.propertyTypes.every((t) => have.propertyTypes!.includes(t)) : false));
}

type Variant = { key: string; pre: Prefilter };

/**
 * Active listings for an area. Reuses any cached fetch for the same area that
 * covers `need` (the user's actual filters), so refinements cost no API calls.
 * Otherwise fetches with the looser `want` prefilter, which leaves room for near
 * misses and relaxations. One request returns up to 500 listings; the first page
 * reports the total, so we fetch only the pages needed, up to `maxPages`.
 */
export async function getListings(intent: Intent, area: Area, need: Prefilter, want: Prefilter = need, maxPages = config.maxPages): Promise<ListingsResult & { pre: Prefilter }> {
  const indexKey = `${intent}|${areaKey(area)}|p${maxPages}`;
  const variants = cacheGet<Variant[]>("listings-index", indexKey)?.value ?? [];
  for (const v of variants) {
    if (!covers(v.pre, need)) continue;
    const hit = cacheGet<ListingsResult>("listings", v.key);
    if (hit) return { ...hit.value, pre: v.pre };
  }
  const result = await fetchListings(intent, area, want, maxPages);
  const key = listingsKey(intent, area, want, maxPages);
  const fresh = variants.filter((v) => v.key !== key && cacheGet("listings", v.key));
  cachePut("listings-index", indexKey, [...fresh, { key, pre: want }], 24 * HOUR);
  return { ...result, pre: want };
}

function listingsKey(intent: Intent, area: Area, pre: Prefilter, maxPages: number) {
  const params = buildParams(area, pre);
  params.set("includeTotalCount", "true");
  return `${intent}|${params.toString()}|p${maxPages}`;
}

async function fetchListings(intent: Intent, area: Area, pre: Prefilter, maxPages: number): Promise<ListingsResult> {
  const params = buildParams(area, pre);
  params.set("includeTotalCount", "true");
  const key = listingsKey(intent, area, pre, maxPages);
  return cached("listings", key, 24 * HOUR, async () => {
    const all: Listing[] = [];
    let total = 0;
    for (let page = 0; page < maxPages; page++) {
      params.set("offset", String(page * PAGE));
      const { rows, total: t } = await fetchPage(intent, params);
      if (page === 0) total = t ?? rows.length;
      all.push(...rows);
      if (rows.length < PAGE || all.length >= total) break;
    }
    // Pages can overlap if listings shift between requests.
    const unique = [...new Map(all.map((l) => [l.id, l])).values()];
    return {
      listings: unique.filter((l) => l.latitude != null && l.longitude != null),
      fetchedAt: Date.now(),
      totalAvailable: Math.max(total, unique.length),
      truncated: unique.length < total,
    };
  });
}
