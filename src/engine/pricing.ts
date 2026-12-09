import type { Intent, Listing } from "../data/rentcast.ts";

/**
 * How a listing's asking price sits against other listings in the same search:
 * $/sqft and days on market vs similar homes, and any earlier listing of the same
 * home at a different price. Uses only listings already fetched, so it's free.
 * It's a comparison, not an appraisal.
 */
export type PriceContext = {
  /** Asking $/sqft (rent: $/sqft per month, to the cent). */
  ppsf?: number;
  /** Median $/sqft of the peer group, and how this home compares (+12 = 12% above). */
  medianPpsf?: number;
  pctVsMedian?: number;
  /** Days on market and the peer group's median. */
  daysOnMarket?: number;
  medianDays?: number;
  /** Who it's compared with, e.g. "3-bed condos" and how many listings that is. */
  peer?: string;
  comps?: number;
  /** True when the fetch was limited to a price range, so peers are homes in that range. */
  priceBand?: boolean;
  /** So far from the median that the listed size or price is more likely wrong than the home a bargain. */
  suspect?: boolean;
  /** An earlier listing of this home in the past 18 months at a different price. */
  previous?: { price: number; date: string; days?: number };
};

const MIN_COMPS = 8;
/** Beyond these, a $/sqft gap usually means a data error (a building's size on a unit listing, a lot-only price). */
const SUSPECT_BELOW = -45;
const SUSPECT_ABOVE = 80;

/** Unit listings sometimes carry the whole building's size; skip sizes no unit plausibly has. */
export function plausibleSize(l: Listing): boolean {
  const s = l.squareFootage;
  if (!s || s < 150) return false;
  return s <= (l.propertyType === "Single Family" ? 15_000 : 5_000) && s <= 1_500 * Math.max(2, (l.bedrooms ?? 0) + 1);
}

const CLASS: Record<string, [string, string]> = {
  "Single Family": ["house", "houses"],
  Manufactured: ["manufactured", "manufactured homes"],
  Townhouse: ["townhouse", "townhouses"],
  Condo: ["condo", "condos and apartments"],
  Apartment: ["condo", "condos and apartments"],
  "Multi-Family": ["multi", "multi-family homes"],
};

function classOf(l: Listing): [string, string] | undefined {
  return l.propertyType ? CLASS[l.propertyType] : undefined;
}

function beds(l: Listing): string | undefined {
  if (l.bedrooms == null) return undefined;
  return l.bedrooms <= 1 ? (l.bedrooms === 0 ? "studio" : "1-bed") : l.bedrooms >= 5 ? "5+ bed" : `${l.bedrooms}-bed`;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

const ppsfOf = (l: Listing, intent: Intent) => {
  if (!l.price || !plausibleSize(l)) return undefined;
  const v = l.price / l.squareFootage!;
  return intent === "rent" ? Math.round(v * 100) / 100 : Math.round(v);
};

type Peers = { label: string; ppsf: number[]; days: number[] };

/** Price context for every listed home in `listings`, keyed by id. */
export function priceContexts(listings: Listing[], intent: Intent, priceBand = false, now = Date.now()): Map<string, PriceContext> {
  const listed = listings.filter((l) => !l.offMarket);
  const groups = new Map<string, Peers>();
  const add = (key: string, label: string, l: Listing) => {
    const g = groups.get(key) ?? groups.set(key, { label, ppsf: [], days: [] }).get(key)!;
    const p = ppsfOf(l, intent);
    if (p != null) g.ppsf.push(p);
    if (l.daysOnMarket != null) g.days.push(l.daysOnMarket);
  };
  for (const l of listed) {
    const c = classOf(l);
    if (!c) continue;
    const b = beds(l);
    add(c[0], c[1], l);
    if (b) add(`${c[0]}|${b}`, `${b} ${c[1]}`, l);
    if (l.zipCode) {
      add(`${l.zipCode}|${c[0]}`, `${c[1]} in ${l.zipCode}`, l);
      if (b) add(`${l.zipCode}|${c[0]}|${b}`, `${b} ${c[1]} in ${l.zipCode}`, l);
    }
  }
  const medians = new Map<string, { label: string; ppsf?: number; days?: number; n: number }>();
  for (const [k, g] of groups) {
    medians.set(k, {
      label: g.label, n: g.ppsf.length,
      ppsf: g.ppsf.length >= MIN_COMPS ? median(g.ppsf) : undefined,
      days: g.days.length >= MIN_COMPS ? median(g.days) : undefined,
    });
  }

  const out = new Map<string, PriceContext>();
  for (const l of listed) {
    const ctx: PriceContext = {};
    const c = classOf(l);
    const b = beds(l);
    // The narrowest peer group with enough listings: location matters most for $/sqft, so the
    // same ZIP first (with, then without bedrooms), then the whole search.
    const z = l.zipCode;
    const keys = c ? [z && b && `${z}|${c[0]}|${b}`, z && `${z}|${c[0]}`, b && `${c[0]}|${b}`, c[0]] : [];
    const peer = keys.map((k) => (k ? medians.get(k) : undefined)).find((m) => m?.ppsf != null);
    const p = ppsfOf(l, intent);
    if (p != null) ctx.ppsf = p;
    if (peer && p != null) {
      ctx.medianPpsf = intent === "rent" ? Math.round(peer.ppsf! * 100) / 100 : Math.round(peer.ppsf!);
      ctx.pctVsMedian = Math.round((p / peer.ppsf! - 1) * 100);
      ctx.peer = peer.label;
      ctx.comps = peer.n;
      if (priceBand) ctx.priceBand = true;
      if (ctx.pctVsMedian <= SUSPECT_BELOW || ctx.pctVsMedian >= SUSPECT_ABOVE) ctx.suspect = true;
    }
    if (l.daysOnMarket != null) {
      ctx.daysOnMarket = l.daysOnMarket;
      const dpeer = peer ?? (c ? medians.get(c[0]) : undefined);
      // Rental days-on-market runs long and erratic (stale listings), so only sales get a typical figure.
      if (intent === "buy" && dpeer?.days != null) ctx.medianDays = Math.round(dpeer.days);
    }
    const prev = previousListing(l, now);
    if (prev) ctx.previous = prev;
    if (Object.keys(ctx).length) out.set(l.id, ctx);
  }
  return out;
}

/** The latest earlier listing period (relisted homes) at a different price, within 18 months. */
function previousListing(l: Listing, now: number): PriceContext["previous"] {
  if (!l.history || !l.price) return undefined;
  const current = l.listedDate?.slice(0, 10);
  const cutoff = now - 548 * 86_400_000;
  const earlier = Object.entries(l.history)
    .filter(([d, h]) => d !== current && h.price && h.removedDate && Date.parse(d) >= cutoff && Date.parse(d) < (current ? Date.parse(current) : now))
    .sort(([a], [b]) => b.localeCompare(a));
  const hit = earlier[0];
  if (!hit || hit[1].price === l.price) return undefined;
  return { price: hit[1].price!, date: hit[0], days: hit[1].daysOnMarket };
}

/** One line for receipts and the model, e.g. "$412/sqft, 12% below the median for 3-bed condos here (46 listings)". */
export function priceContextText(x: PriceContext, intent: Intent): string | undefined {
  const parts: string[] = [];
  const fmt = (v: number) => (intent === "rent" ? `$${v.toFixed(2)}/sqft/mo` : `$${v.toLocaleString()}/sqft`);
  if (x.ppsf != null && x.pctVsMedian != null && x.medianPpsf != null) {
    const where = x.priceBand ? `${x.peer} in this price range` : `${x.peer} listed now`;
    const rel = Math.abs(x.pctVsMedian) < 3 ? "about the median" : `${Math.abs(x.pctVsMedian)}% ${x.pctVsMedian < 0 ? "below" : "above"} the median (${fmt(x.medianPpsf)})`;
    parts.push(`${fmt(x.ppsf)}, ${rel} for ${where} (${x.comps} listings)${x.suspect ? ", so far off that the listed size or price may be wrong" : ""}`);
  }
  if (x.daysOnMarket != null) parts.push(`${x.daysOnMarket} day${x.daysOnMarket === 1 ? "" : "s"} on market${x.medianDays != null ? ` (typical: ${x.medianDays})` : ""}`);
  if (x.previous) {
    const m = new Date(x.previous.date).toLocaleString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
    const price = intent === "rent" ? `$${x.previous.price.toLocaleString()}/mo` : `$${x.previous.price.toLocaleString()}`;
    parts.push(`listed before at ${price} (${m}${x.previous.days ? `, ${x.previous.days} days` : ""})`);
  }
  return parts.length ? parts.join("; ") : undefined;
}
