import { config } from "../config.ts";
import { cached, DAY } from "../cache.ts";
import { RentCastError } from "./rentcast.ts";

/**
 * Public property records via RentCast (one request per home, cached 30 days).
 * Listings don't carry garage, pool or stories; records do, so we look them up
 * only for the homes we're about to show.
 */
export type PropertyRecord = {
  id: string;
  subdivision?: string;
  zoning?: string;
  lastSaleDate?: string;
  lastSalePrice?: number;
  features?: {
    garage?: boolean;
    garageSpaces?: number;
    garageType?: string;
    pool?: boolean;
    poolType?: string;
    fireplace?: boolean;
    fireplaceType?: string;
    cooling?: boolean;
    coolingType?: string;
    heating?: boolean;
    heatingType?: string;
    floorCount?: number;
    foundationType?: string;
    exteriorType?: string;
    roofType?: string;
    viewType?: string;
    unitCount?: number;
  };
  taxAssessments?: Record<string, { year: number; value?: number; land?: number; improvements?: number }>;
  propertyTaxes?: Record<string, { year: number; total?: number }>;
};

/** Returns null when RentCast has no record for this id (cached so we don't ask twice). */
export async function getRecord(id: string): Promise<PropertyRecord | null> {
  return cached("record", id, 30 * DAY, async () => {
    if (!config.rentcastKey) throw new RentCastError("RENTCAST_API_KEY is not set on the server");
    if (config.cacheOnly) throw new RentCastError("cache-only mode");
    console.log(`rentcast GET /properties/${id}`);
    const res = await fetch(`https://api.rentcast.io/v1/properties/${encodeURIComponent(id)}`, {
      headers: { "X-Api-Key": config.rentcastKey, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new RentCastError(`RentCast ${res.status}`, res.status);
    const r = (await res.json()) as PropertyRecord & { owner?: unknown; ownerOccupied?: unknown; history?: unknown; legalDescription?: unknown };
    // Keep only what we use; never store owner names.
    const { owner: _o, ownerOccupied: _oo, history: _h, legalDescription: _l, ...rest } = r;
    return rest;
  });
}
