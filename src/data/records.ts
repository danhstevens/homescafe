import { cached, DAY } from "../cache.ts";
import { RentCastError } from "./rentcast-error.ts";
import { rentcastFetch } from "./quota.ts";

/**
 * Public property records via RentCast (one request per home, cached 30 days).
 * Listings don't carry garage, pool or stories; records do, so we look them up
 * only for the homes we're about to show.
 */
export type PropertyRecord = {
  id: string;
  formattedAddress?: string;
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
    architectureType?: string;
    roomCount?: number;
    unitCount?: number;
  };
  taxAssessments?: Record<string, { year: number; value?: number; land?: number; improvements?: number }>;
  propertyTaxes?: Record<string, { year: number; total?: number }>;
};

/** The most recent year's property tax bill on the record. */
export function latestPropertyTax(rec: PropertyRecord | null | undefined): { year: number; total: number } | undefined {
  const bills = Object.values(rec?.propertyTaxes ?? {}).filter((t): t is { year: number; total: number } => t.total != null);
  return bills.sort((a, b) => b.year - a.year)[0];
}

/** Returns null when RentCast has no record for this id (cached so we don't ask twice). */
export async function getRecord(id: string): Promise<PropertyRecord | null> {
  return cached("record", id, 30 * DAY, async () => {
    const res = await rentcastFetch(`/properties/${encodeURIComponent(id)}`, { timeoutMs: 15_000 });
    if (res.status === 404) return null;
    if (!res.ok) throw new RentCastError(`RentCast ${res.status}`, res.status);
    return sanitize(await res.json());
  });
}

/** Keep only what we use; never store owner names or mailing addresses. */
export function sanitize(raw: unknown): PropertyRecord {
  const { owner: _o, ownerOccupied: _oo, history: _h, legalDescription: _l, assessorID: _a, ...rest } = raw as PropertyRecord & Record<string, unknown>;
  return rest as PropertyRecord;
}
