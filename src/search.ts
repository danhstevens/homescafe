import { z } from "zod";
import { config } from "./config.ts";
import { cacheGet, cachePut, DAY, mapLimit } from "./cache.ts";
import { rememberHome, rememberSeen } from "./details.ts";
import { AreaInput, resolveArea, UserError, type AreaShape } from "./area.ts";
import { getListings, RentCastError, type Estimate, type Intent, type Listing, type Prefilter } from "./data/rentcast.ts";
import { getRecord } from "./data/records.ts";
import { rentcastUsage } from "./data/quota.ts";
import { getEstimate, getProperties, recordToHome } from "./data/properties.ts";
import { photoUrls, type Photos } from "./data/imagery.ts";
import { portalLinks } from "./data/links.ts";
import { bboxOf, center, type LatLng } from "./geo.ts";
import { applySecondOpinion, CriterionInput, isActive, normalizeLedger, secondOpinionTexts, usesRecords, type Criterion } from "./engine/ledger.ts";
import { maxPriceFor } from "./engine/payment.ts";
import { fairHousingSecondOpinion } from "./data/jev.ts";
import { evaluate, evaluateOne, money, type Context, type Evaluated, type Receipt } from "./engine/evaluate.ts";
import { BY_FIT, order, orderLabel, resolveOrder, SORTS, type Order, type Sort } from "./engine/order.ts";
import { enrich, needsEnrichment } from "./engine/enrich.ts";
import { gapRatio, gapText, narrowings, relaxations, type Narrowing, type NearMiss, type Relaxation } from "./engine/relax.ts";
import { plausibleSize, priceContexts, priceContextText, type PriceContext } from "./engine/pricing.ts";

export const SearchInput = {
  area: AreaInput,
  intent: z.enum(["buy", "rent"]).default("buy"),
  criteria: z.array(CriterionInput).max(25).default([]),
  market: z.enum(["listed", "all"]).default("listed")
    .describe('"listed" = homes currently for sale/rent. "all" = also homes not on the market (public records), for "doesn\'t have to be for sale", "off-market", "every home that fits". Areas hold thousands of homes on record and each search sees up to 1,000, so prefer a ZIP, a neighborhood or a 1-3 mile radius.'),
  sort: z.enum(SORTS).default("fit")
    .describe('Order of the list. "fit" (default) ranks by how well each home meets the nice-to-haves. Use another only when the user asks for an order: "cheapest first" = price_low, price_high, newest (latest listed), largest (square footage), closest (shortest commute or distance for one of the criteria). Homes confirmed on every must-have always come first.'),
  sortCriterion: z.string().max(40).optional()
    .describe('For sort "closest" only: the id of the commute, distance or near criterion to sort by. Defaults to the first commute.'),
};
const SearchInputObject = z.object(SearchInput);
export type SearchArgs = z.infer<typeof SearchInputObject>;

export { UserError };

/**
 * RentCast prefilters from the hard filters. `need` is exactly what the user
 * asked for; `want` adds a margin so one fetch also covers near misses and
 * relaxations. A cached fetch that covers `need` is reused as is.
 */
function prefilterFor(ledger: Criterion[], intent: Intent): { need: Prefilter; want: Prefilter } {
  const need: Prefilter = {};
  const want: Prefilter = {};
  // Two limits on price (a budget and a monthly payment) fetch up to the lower one.
  const capPrice = (value: number) => {
    need.priceMax = Math.min(need.priceMax ?? Infinity, value);
    want.priceMax = Math.min(want.priceMax ?? Infinity, Math.round(value * 1.2));
  };
  for (const c of ledger) {
    if (!isActive(c) || c.mode !== "filter") continue;
    if (c.check.kind === "payment" && intent === "buy") {
      // No home priced above this can make the payment, whatever its tax and HOA fee turn out to be.
      const ceiling = maxPriceFor(c.check.maxMonthly, c.check);
      if (ceiling != null) capPrice(ceiling);
    }
    if (c.check.kind !== "field" || typeof c.check.value !== "number") continue;
    const { field, op, value } = c.check;
    if (field === "price" && op === "<=") capPrice(value);
    if (field === "price" && op === ">=") { need.priceMin = value; want.priceMin = Math.round(value * 0.8); }
    if (field === "bedrooms" && op === ">=") { need.bedroomsMin = value; want.bedroomsMin = Math.max(0, value - 1); }
    // Property records come 500 at a time from areas with thousands of homes, so
    // narrowing them server-side (with a margin for near misses) decides which we see.
    if (field === "squareFootage" || field === "yearBuilt" || field === "lotSize" || field === "bathrooms") {
      const r = (want.ranges ??= {});
      const [lo, hi] = r[field] ?? [undefined, undefined];
      const margin = field === "yearBuilt" ? 5 : field === "bathrooms" ? 0.5 : Math.round(value * 0.1);
      if (op === ">=") r[field] = [Math.max(0, value - margin), hi];
      if (op === "<=") r[field] = [lo, value + margin];
    }
  }
  return { need, want };
}

/** Filters whose relaxations may undercount, because the fetch itself was limited by them. */
function narrowedBy(ledger: Criterion[], pre: Prefilter): Set<string> {
  const out = new Set<string>();
  for (const c of ledger) {
    if (!isActive(c) || c.mode !== "filter") continue;
    if (c.check.kind === "payment" && pre.priceMax != null) out.add(c.id);
    if (c.check.kind !== "field") continue;
    const f = c.check.field, op = c.check.op;
    if ((f === "price" && op === "<=" && pre.priceMax != null) || (f === "price" && op === ">=" && pre.priceMin != null) || (f === "bedrooms" && pre.bedroomsMin != null)) out.add(c.id);
  }
  return out;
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
  /** Not on the market: from public records (market "all"). */
  offMarket?: boolean;
  estimate?: Estimate;
  lastSale?: { price: number; date: string };
  fit: number;
  receipts: Receipt[];
  links: { label: string; href: string }[];
  photos?: Photos;
  /** Set on near misses: the one hard filter this home misses. */
  nearMiss?: NearMiss;
  /** Unit (e.g. "Apt 4K") and building street address, for homes in a multi-unit building. */
  unit?: string;
  building?: string;
  /** Set when several units in one building qualify: all of them (this one first), shown as one card. */
  units?: HomeCard[];
  /** Listed homes: $/sqft and days on market vs similar listings in this search, earlier listing price. */
  priceContext?: PriceContext;
};

export type Extreme = { label: string; homes: { id: string; address: string; value: string }[] };

export type Anchor = { criterionId: string; label: string; lat: number; lng: number };

export type SearchResult = {
  view: "results";
  /** Echo of the inputs, so the widget can re-run the search with edits. */
  query: { area: z.infer<typeof AreaInput>; intent: Intent; criteria: CriterionInput[]; market?: "listed" | "all"; sort?: Sort; sortCriterion?: string };
  intent: Intent;
  /** Where, as it reads after a count: "in Denver, CO", "within 1 mi of Sloan's Lake, Denver, CO". */
  areaLabel: string;
  /** Set when the area is a named place or a circle: its outline for the map, and how it was drawn. */
  area?: AreaShape & { note?: string };
  ledger: Criterion[];
  /** matches = no hard filter missed; confirmed = every hard filter verified as met. */
  totals: {
    inArea: number; matches: number; confirmed: number; nearMisses: number;
    /** Matches with a must-have we haven't checked yet (records are looked up for the homes shown). The rest of matches - confirmed couldn't be verified. */
    unchecked: number;
    /** market "all": the same counts for homes that aren't on the market. */
    offMarket?: { inArea: number; matches: number; confirmed: number };
  };
  /** The order of results and offMarket, as applied, and in words ("price, lowest first"). */
  sort: Order & { label: string };
  results: HomeCard[];
  nearMisses: HomeCard[];
  /** market "all": best-fitting homes that aren't on the market. */
  offMarket: HomeCard[];
  /** Ways to loosen a must-have, with counts. Empty when plenty of homes already fit: nobody with a long list needs a longer one. */
  relaxations: Relaxation[];
  /** The opposite, when plenty fit: nice-to-haves that would shorten the list as must-haves, with counts. */
  narrowings: Narrowing[];
  anchors: Anchor[];
  /** Best homes across ALL matches by each measurable thing, so "which is cheapest / closest" isn't answered from the top 10 only. */
  extremes: Extreme[];
  source: {
    listingsFetchedAt: number; truncated: boolean; totalAvailable: number;
    /** Named places: listings fetched from the circle around the place, before keeping those inside it. */
    fetchedAround?: number;
    /** market "all": homes from public records that aren't listed. */
    offMarket?: {
      count: number; totalAvailable: number; truncated: boolean;
      /** Records fetched before keeping those inside a named place or district; `count` is what's left. */
      fetched?: number;
    };
  };
  error?: string;
};

function toCard(e: Evaluated, nearMiss?: NearMiss): HomeCard {
  const l: Listing = e.listing;
  return {
    id: l.id,
    address: l.addressLine1 ? [l.addressLine1, l.addressLine2].filter(Boolean).join(", ") : l.formattedAddress,
    city: l.city, state: l.state, zipCode: l.zipCode,
    latitude: l.latitude, longitude: l.longitude,
    price: l.price, bedrooms: l.bedrooms, bathrooms: l.bathrooms,
    squareFootage: l.squareFootage, lotSize: l.lotSize, yearBuilt: l.yearBuilt,
    propertyType: l.propertyType, hoaFee: l.hoa?.fee, daysOnMarket: l.daysOnMarket, listingType: l.listingType,
    offMarket: l.offMarket, estimate: l.estimate,
    lastSale: l.lastSalePrice && l.lastSaleDate ? { price: l.lastSalePrice, date: l.lastSaleDate.slice(0, 10) } : undefined,
    fit: e.score,
    receipts: e.receipts,
    links: portalLinks(l),
    photos: l.latitude != null && l.longitude != null ? photoUrls(l.latitude, l.longitude, l.yearBuilt) : undefined,
    nearMiss,
    ...(l.addressLine2 && l.addressLine1 ? { unit: l.addressLine2, building: l.addressLine1 } : {}),
  };
}

/**
 * Units in one building (same street address, different unit) share a card and a
 * map pin, so one complex can't fill the list. A group sits where its best unit ranks.
 */
type Group = { lead: Evaluated; rest: Evaluated[] };

/**
 * A parking or storage space sold on its own ("2960 Inca St, Unit PK099", $60K), which
 * RentCast types as a home. Only when the listing also has no beds and no size, so a
 * home is never dropped for its unit name alone.
 */
export function isParkingOrStorage(l: Listing): boolean {
  return l.bedrooms == null && l.squareFootage == null
    && /(?:^|[\s#])(?:PK|PKG|P-)\s*\d|\b(?:parking|storage|garage space)\b/i.test(l.addressLine2 ?? "");
}

export function buildingKey(l: Listing): string | undefined {
  if (!l.addressLine1 || !l.addressLine2) return undefined;
  return `${l.addressLine1.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()}|${l.zipCode ?? l.city ?? ""}`;
}

function byBuilding(rows: Evaluated[], also: (e: Evaluated) => string = () => ""): Group[] {
  const out: Group[] = [];
  const at = new Map<string, Group>();
  for (const e of rows) {
    const b = buildingKey(e.listing);
    const k = b && `${b}#${also(e)}`;
    const g = k ? at.get(k) : undefined;
    if (g) { g.rest.push(e); continue; }
    const ng: Group = { lead: e, rest: [] };
    out.push(ng);
    if (k) at.set(k, ng);
  }
  return out;
}

function groupCard(g: Group, nearMiss?: NearMiss): HomeCard {
  const card = toCard(g.lead, nearMiss);
  if (g.rest.length) card.units = [g.lead, ...g.rest].map((e) => ({ ...toCard(e), photos: undefined }));
  return card;
}

/** Near misses group only with units in the same building that miss the same thing. */
const nearGroups = (rows: Evaluated[], ledger: Criterion[]) => byBuilding(nearMissRows(rows, ledger), (e) => e.misses[0]!);

const MAX_RESULTS = 25;
const MAX_NEAR = 6;
const MAX_OFF = 12;
/** Branches of a chain marked on the map, nearest the homes on screen first. */
const MAX_BRANCHES = 6;
/** Fewer matching homes (cards) than this is a short list, and worth showing how to open up. */
export const SCARCE_BELOW = 12;
/** Record lookups keep going until this many listed homes (cards) are confirmed on every must-have. */
const ENOUGH_CONFIRMED = 6;

/**
 * Homes on screen: listed matches and near misses, plus (market "all") the best
 * unlisted matches, which get their own section rather than competing with homes
 * you can buy or rent today.
 */
function shownRows(evaluated: Evaluated[], ledger: Criterion[], by: Order): Evaluated[] {
  const listed = evaluated.filter((e) => !e.listing.offMarket);
  const off = evaluated.filter((e) => e.listing.offMarket && e.misses.length === 0);
  const groups = [
    ...byBuilding(order(listed.filter((e) => e.misses.length === 0), by)).slice(0, MAX_RESULTS),
    ...nearGroups(listed, ledger).slice(0, MAX_NEAR),
    ...byBuilding(order(off, by)).slice(0, MAX_OFF),
  ];
  // Each card's lead home first, so per-home lookups reach every card before extra units.
  return [...groups.map((g) => g.lead), ...groups.flatMap((g) => g.rest)];
}

/**
 * The ledger after the fair-housing rules, then the model's second opinion on what they let
 * through, when a TypeSafe key is set. The second opinion can only add declines. Declines the
 * rules missed, and answers close to the line, are logged: they're where a new rule belongs.
 */
async function screenedLedger(criteria: CriterionInput[]): Promise<Criterion[]> {
  const ledger = normalizeLedger(criteria);
  const yes = await fairHousingSecondOpinion(secondOpinionTexts(ledger));
  for (const c of ledger) {
    const p = yes.get(c.id);
    if (p === undefined || p < 0.5) continue;
    const what = p >= config.jevDeclineAt ? "declined" : `left alone (below ${config.jevDeclineAt})`;
    console.warn(`jev: ${what} "${c.label}" (p=${p.toFixed(2)}); no fair-housing rule matched it`);
  }
  return applySecondOpinion(ledger, yes, config.jevDeclineAt, config.jevModel);
}

export async function runSearch(args: SearchArgs): Promise<SearchResult> {
  const started = Date.now();
  // The fair-housing second opinion waits on the network too, so it runs while the area is looked up.
  const [where, ledger] = await Promise.all([resolveArea(args.area), screenedLedger(args.criteria)]);
  const area = where.fetch;
  // A named place is fetched as the circle that covers it, then cut to the place itself.
  const inPlace = <T extends { latitude?: number; longitude?: number }>(rows: T[]) =>
    where.keep ? rows.filter((r) => where.keep!({ lat: r.latitude!, lng: r.longitude! })) : rows;
  const by = resolveOrder(args.sort, args.sortCriterion, ledger);
  const { need, want } = prefilterFor(ledger, args.intent);
  const fetched = await getListings(args.intent, area, need, want);
  const { fetchedAt, truncated, totalAvailable, pre } = fetched;
  const listings = inPlace(fetched.listings).filter((l) => !isParkingOrStorage(l));
  const source: SearchResult["source"] = { listingsFetchedAt: fetchedAt, truncated, totalAvailable, ...(where.keep ? { fetchedAround: fetched.listings.length } : {}) };
  const query = { area: args.area, intent: args.intent, criteria: args.criteria, market: args.market, sort: by.sort, sortCriterion: by.criterionId };
  const ctx: Context = { records: new Map() };
  const anchors: Anchor[] = [];
  let branchesBy = new Map<string, Map<string, { label: string; lat: number; lng: number }>>();

  // market "all": every home in the area from public records, not just what's listed.
  // Records carry garage/pool/stories, so record checks are free for all of them.
  const offMarket: Listing[] = [];
  if (args.market === "all") {
    const props = await getProperties(area, want);
    const listed = new Set(listings.map((l) => l.id));
    for (const rec of inPlace(props.records)) {
      ctx.records!.set(rec.id, rec);
      if (!listed.has(rec.id)) offMarket.push(recordToHome(rec));
    }
    source.offMarket = { count: offMarket.length, totalAvailable: props.totalAvailable, truncated: props.truncated, ...(where.keep ? { fetched: props.records.length } : {}) };
  }
  const homes = [...listings, ...offMarket];

  // Computed checks only matter for homes within one miss of matching.
  if (needsEnrichment(ledger)) {
    const candidates = evaluate(homes, ledger, args.intent).filter((e) => e.misses.length <= 1).map((e) => e.listing);
    const bb = bboxOf(candidates.map((l) => ({ lat: l.latitude!, lng: l.longitude! })));
    const focus: LatLng | undefined = area.kind === "radius" ? { lat: area.latitude, lng: area.longitude } : bb && center(bb);
    // At least the minimum, and whatever's left before the deadline when the listings came quickly.
    const waitMs = Math.max(config.enrichBudgetMs, config.enrichDeadlineMs - (Date.now() - started));
    const en = await enrich(candidates, ledger, focus, waitMs);
    ctx.computed = en.computed;
    ctx.pending = en.pending;
    for (const c of ledger) {
      c.method = en.methods.get(c.id) ?? c.method;
      // A check that couldn't run at all gets its reason in the ledger, not just per home.
      if (en.pending.has(c.id)) c.note = en.pending.get(c.id);
      const a = en.anchors.get(c.id);
      if (a) anchors.push({ criterionId: c.id, label: a.label, lat: a.lat, lng: a.lng });
    }
    branchesBy = en.branches;
  }

  const evaluated = evaluate(homes, ledger, args.intent, ctx);
  if (ledger.some((c) => isActive(c) && usesRecords(c.check))) {
    const records = ctx.records!;
    // A must-have from records (pool, single-story) knocks out most homes once checked, so keep
    // checking the next homes in line, up to twice the budget, until a screenful is confirmed.
    const mustHave = ledger.some((c) => isActive(c) && usesRecords(c.check) && c.mode === "filter");
    const enough = () => byBuilding(evaluated.filter((e) => !e.listing.offMarket && e.misses.length === 0 && e.unverified.length === 0)).length >= ENOUGH_CONFIRMED;
    // A home is looked up only if a record would settle something for it: one already over a
    // monthly payment on principal and interest alone has nothing left to learn from its tax bill.
    const fromRecords = new Set(ledger.filter((c) => isActive(c) && usesRecords(c.check)).map((c) => c.id));
    const at = new Map(evaluated.map((e, i) => [e.listing.id, i]));
    const waiting = (l: Listing) => evaluated[at.get(l.id)!]!.receipts.some((r) => r.unchecked && fromRecords.has(r.criterionId));
    await lookupShown(evaluated, ledger, args.intent, ctx, by, "record", config.recordBudget * (mustHave ? 2 : 1),
      (l) => !records.has(l.id) && waiting(l), async (l) => { records.set(l.id, await getRecord(l.id)); },
      mustHave ? { rounds: 4, perRound: config.recordBudget, enough } : undefined);
  }
  // Unlisted homes have no asking price; estimate it for the ones on screen when price matters.
  if (offMarket.length && ledger.some((c) => isActive(c) && (c.check.kind === "payment" || (c.check.kind === "field" && (c.check.field === "price" || c.check.field === "pricePerSqft"))))) {
    await lookupShown(evaluated, ledger, args.intent, ctx, by, "estimate", config.estimateBudget,
      (l) => !!l.offMarket && l.estimate === undefined, async (l) => { l.estimate = (await getEstimate(l, args.intent)) ?? undefined; });
  }

  const result = buildResult(evaluated, ledger, args.intent, where.label, source, narrowedBy(ledger, pre), query, by);
  // A chain's branches go on the map: the ones nearest the homes on screen, not every one in the metro.
  const onScreen = [...result.results, ...result.nearMisses, ...result.offMarket].flatMap((h) => [h.id, ...(h.units ?? []).map((u) => u.id)]);
  for (const [criterionId, nearest] of branchesBy) {
    const seen = new Set<string>();
    for (const id of onScreen) {
      const b = nearest.get(id);
      const key = b && `${b.lat.toFixed(5)},${b.lng.toFixed(5)}`;
      if (!b || seen.has(key!) || seen.size >= MAX_BRANCHES) continue;
      seen.add(key!);
      anchors.push({ criterionId, label: b.label, lat: b.lat, lng: b.lng });
    }
  }
  result.anchors = anchors;
  if (where.shape) result.area = { ...where.shape, ...(where.note ? { note: where.note } : {}) };

  // Remember what's on screen (its listing, record, receipts and price context) so
  // get_home_details and compare_homes cost nothing for it and show the same evidence.
  const priceCtx = new Map<string, PriceContext>();
  const walk = (c: HomeCard) => { if (c.priceContext) priceCtx.set(c.id, c.priceContext); c.units?.forEach(walk); };
  [...result.results, ...result.nearMisses, ...result.offMarket].forEach(walk);
  const searchedAt = Date.now();
  const remember = (e: Evaluated) => {
    rememberHome(args.intent, e.listing);
    rememberSeen(args.intent, e.listing.id, { receipts: e.receipts, ledger, anchors, priceContext: priceCtx.get(e.listing.id), searchedAt });
  };
  for (const e of shownRows(evaluated, ledger, by)) {
    remember(e);
    const rec = ctx.records?.get(e.listing.id);
    if (rec && !cacheGet("record", e.listing.id)) cachePut("record", e.listing.id, rec, 30 * DAY);
  }
  const byListing = new Map(evaluated.map((e) => [e.listing.id, e]));
  for (const x of result.extremes) for (const h of x.homes) { const e = byListing.get(h.id); if (e) remember(e); }
  return result;
}

/**
 * Per-home lookups (public records, value estimates) cost one request each, so
 * they run only for the homes we're about to show (in the order they'll be
 * listed). Re-checks those homes and repeats once if the new facts knocked some
 * out. Bounded by a budget.
 */
async function lookupShown(
  evaluated: Evaluated[], ledger: Criterion[], intent: Intent, ctx: Context, by: Order, what: string, budget: number,
  needs: (l: Listing) => boolean, fetch: (l: Listing) => Promise<void>,
  opts: { rounds: number; perRound: number; enough?: () => boolean } = { rounds: 2, perRound: Infinity },
) {
  const index = new Map(evaluated.map((e, i) => [e.listing.id, i]));
  const tried = new Set<string>();
  for (let round = 0; round < opts.rounds && budget > 0 && !opts.enough?.(); round++) {
    // Homes on screen first. Looking for enough confirmed homes, go on down the ranked list: a
    // home whose record didn't settle it stays on screen, and would otherwise end the search there.
    const rows = shownRows(evaluated, ledger, by);
    if (opts.enough) {
      const seen = new Set(rows.map((e) => e.listing.id));
      rows.push(...order(evaluated.filter((e) => !e.listing.offMarket && e.misses.length === 0 && !seen.has(e.listing.id)), by));
    }
    const want = rows.map((e) => e.listing).filter((l) => !tried.has(l.id) && needs(l)).slice(0, Math.min(budget, opts.perRound));
    if (!want.length) break;
    // The budget is for paid requests: a home already in the cache costs nothing.
    const spentBefore = rentcastUsage().used;
    let failed = false;
    await mapLimit(want, 5, async (l) => {
      tried.add(l.id);
      if (failed) return;
      try {
        await fetch(l);
      } catch (err) {
        failed = true;
        console.error(`${what} lookup failed:`, err instanceof Error ? err.message : err);
      }
    });
    budget -= rentcastUsage().used - spentBefore;
    for (const l of want) evaluated[index.get(l.id)!] = evaluateOne(l, ledger, intent, ctx);
    if (failed) break;
  }
}

/**
 * Homes that miss exactly one hard filter, closest first. Interleaved across the
 * missed filters so the short list shows each trade-off (a bit over budget, one
 * bed short, a few minutes farther) rather than six of the same.
 */
function nearMissRows(evaluated: Evaluated[], ledger: Criterion[]): Evaluated[] {
  const byId = new Map(ledger.map((c) => [c.id, c]));
  const groups = new Map<string, { e: Evaluated; gap: number }[]>();
  for (const e of evaluated) {
    if (e.misses.length !== 1) continue;
    const id = e.misses[0]!;
    const gap = gapRatio(byId.get(id)!, e.receipts.find((r) => r.criterionId === id));
    (groups.get(id) ?? groups.set(id, []).get(id)!).push({ e, gap });
  }
  const sorted = [...groups.values()].map((g) => g.sort((a, b) => a.gap - b.gap || b.e.score - a.e.score));
  sorted.sort((a, b) => a[0]!.gap - b[0]!.gap);
  const out: Evaluated[] = [];
  for (let i = 0; out.length < evaluated.length; i++) {
    let added = false;
    for (const g of sorted) if (g[i]) { out.push(g[i]!.e); added = true; }
    if (!added) break;
  }
  return out;
}

/** Pure: evaluated homes + ledger -> result. No I/O. */
export function buildResult(
  evaluated: Evaluated[], ledger: Criterion[], intent: Intent, label: string,
  source: SearchResult["source"], narrowedBy: Set<string> = new Set(), query?: SearchResult["query"], by: Order = BY_FIT,
): SearchResult {
  // Unlisted homes (market "all") get their own section; counts, near misses and
  // relaxations describe homes you can act on today.
  const off = order(evaluated.filter((e) => e.listing.offMarket && e.misses.length === 0), by);
  const confirmed = (rows: Evaluated[]) => rows.filter((e) => e.unverified.length === 0).length;
  evaluated = evaluated.filter((e) => !e.listing.offMarket);
  const matches = order(evaluated.filter((e) => e.misses.length === 0), by);
  const cards = byBuilding(matches);
  // Scarce is about homes confirmed on every must-have: unverified ones aren't a list to choose from yet.
  const scarce = byBuilding(matches.filter((e) => e.unverified.length === 0)).length < SCARCE_BELOW;
  const near = nearMissRows(evaluated, ledger);
  const byId = new Map(ledger.map((c) => [c.id, c]));
  // Peers are every listing fetched; if the fetch was limited to a price range, they're homes in that range.
  const band = [...narrowedBy].some((id) => { const c = byId.get(id); return c?.check.kind === "payment" || (c?.check.kind === "field" && c.check.field === "price"); });
  const pc = priceContexts(evaluated.map((e) => e.listing), intent, band);
  const priced = (card: HomeCard): HomeCard => {
    const x = pc.get(card.id);
    if (x) card.priceContext = x;
    card.units?.forEach(priced);
    return card;
  };
  return {
    view: "results",
    query: query ?? { area: {}, intent, criteria: [] },
    intent,
    areaLabel: label,
    ledger,
    totals: {
      inArea: evaluated.length, matches: matches.length, confirmed: confirmed(matches), nearMisses: near.length,
      unchecked: matches.filter((e) => e.unchecked.length > 0).length,
      ...(source.offMarket ? { offMarket: { inArea: source.offMarket.count, matches: off.length, confirmed: confirmed(off) } } : {}),
    },
    sort: { ...by, label: orderLabel(by, ledger) },
    results: cards.slice(0, MAX_RESULTS).map((g) => priced(groupCard(g))),
    nearMisses: byBuilding(near, (e) => e.misses[0]!).slice(0, MAX_NEAR).map((g) => {
      const e = g.lead;
      const c = byId.get(e.misses[0]!)!;
      const r = e.receipts.find((x) => x.criterionId === c.id);
      return priced(groupCard(g, { criterionId: c.id, label: c.label, evidence: r?.evidence ?? "", gap: gapText(c, r, intent) }));
    }),
    offMarket: byBuilding(off).slice(0, MAX_OFF).map((g) => groupCard(g)),
    relaxations: scarce ? relaxations(evaluated, ledger, intent, narrowedBy) : [],
    narrowings: scarce ? [] : narrowings(matches, ledger),
    anchors: [],
    extremes: extremesOf(matches, ledger, intent, pc),
    source,
  };
}

export function errorResult(err: unknown, args: Partial<SearchArgs>): SearchResult {
  const msg = err instanceof UserError ? err.message
    : err instanceof RentCastError ? (err.status === 429 ? "The listings provider is rate-limiting us; try again in a minute."
      : err.status === 504 ? "The listings provider took too long to answer for an area this size. Try again in a minute; if it fails again, search a city or ZIP code inside it (add a school district as a must-have to keep that limit)."
      : `Listings provider error: ${err.message}`)
    : "Something went wrong running this search.";
  return {
    view: "results", query: { area: args.area ?? {}, intent: args.intent ?? "buy", criteria: args.criteria ?? [] },
    intent: args.intent ?? "buy", areaLabel: "", ledger: [], totals: { inArea: 0, matches: 0, confirmed: 0, nearMisses: 0, unchecked: 0 },
    sort: { ...BY_FIT, label: "best fit" }, results: [], nearMisses: [], offMarket: [], relaxations: [], narrowings: [], anchors: [], extremes: [],
    source: { listingsFetchedAt: 0, truncated: false, totalAvailable: 0 }, error: msg,
  };
}

/** Top 3 matches by price, size and each commute/distance criterion. */
function extremesOf(matches: Evaluated[], ledger: Criterion[], intent: Intent, pc: Map<string, PriceContext> = new Map()): Extreme[] {
  const out: Extreme[] = [];
  const addr = (l: Listing) => (l.addressLine1 ? [l.addressLine1, l.addressLine2].filter(Boolean).join(", ") : l.formattedAddress);
  const pick = (label: string, val: (e: Evaluated) => number | undefined, fmt: (e: Evaluated, v: number) => string, dir: 1 | -1) => {
    const rows = matches.map((e) => ({ e, v: val(e) })).filter((r): r is { e: Evaluated; v: number } => r.v != null)
      .sort((a, b) => dir * (a.v - b.v))
      // One home per building, so three units of one tower don't fill the answer.
      .filter((r, i, all) => { const b = buildingKey(r.e.listing); return !b || all.findIndex((x) => buildingKey(x.e.listing) === b) === i; })
      .slice(0, 3);
    if (rows.length) out.push({ label, homes: rows.map(({ e, v }) => ({ id: e.listing.id, address: addr(e.listing), value: fmt(e, v) })) });
  };
  for (const c of ledger) {
    if (!isActive(c) || (c.check.kind !== "commute" && c.check.kind !== "near" && c.check.kind !== "distance")) continue;
    const receipt = (e: Evaluated) => e.receipts.find((r) => r.criterionId === c.id);
    pick(`Shortest/closest for "${c.label}"`, (e) => { const r = receipt(e); return r?.status === "met" ? r.value : undefined; }, (e) => receipt(e)!.evidence, 1);
  }
  pick("Lowest price", (e) => e.listing.price, (_e, v) => (intent === "rent" ? `$${v.toLocaleString()}/mo` : money(v)), 1);
  pick("Largest", (e) => (plausibleSize(e.listing) ? e.listing.squareFootage : undefined), (_e, v) => `${v.toLocaleString()} sqft`, -1);
  pick("Lowest $/sqft vs similar listings (a comparison, not an appraisal)", (e) => { const x = pc.get(e.listing.id); return x?.suspect ? undefined : x?.pctVsMedian; },
    (e) => priceContextText({ ...pc.get(e.listing.id)!, daysOnMarket: undefined, previous: undefined }, intent)!, 1);
  return out;
}
