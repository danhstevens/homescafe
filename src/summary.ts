import { isActive, usesRecords, type Criterion } from "./engine/ledger.ts";
import type { Receipt } from "./engine/evaluate.ts";
import { priceContextText } from "./engine/pricing.ts";
import { SCARCE_BELOW, type HomeCard, type SearchResult } from "./search.ts";

/**
 * A search result as text: what the model reads. The widget shows the same result as cards
 * and a map; this says it in lines, with how to talk about it. Anything the model should
 * say has to be written here, because it can't be relied on to infer it from the data.
 */
export function summarize(r: SearchResult): string {
  const home = homeWording(r);
  return [
    headline(r),
    ...searchArea(r),
    ...notOnTheMarketHeadline(r),
    ...ledgerAsRead(r),
    ...bestAcrossAllMatches(r),
    ...topMatches(r, home),
    ...nearMisses(r, home),
    ...notOnTheMarket(r, home),
    ...waysToChangeTheList(r),
    ...coverage(r),
    replyStyle(r),
  ].join("\n");
}

/** The count to lead with, and what stands between it and the looser counts. */
function headline(r: SearchResult): string {
  const t = r.totals;
  const unverified = t.matches - t.confirmed - t.unchecked;
  const recordMust = r.ledger.filter((c) => isActive(c) && c.mode === "filter" && usesRecords(c.check)).map((c) => (c.check.kind === "payment" ? `property tax for "${c.label}"` : c.label));
  if (!r.ledger.some((c) => isActive(c) && c.mode === "filter")) {
    const prefs = r.ledger.some(isActive);
    return `${t.inArea} active ${r.intent === "rent" ? "rentals" : "for-sale listings"} ${r.areaLabel}. The user gave no must-haves, so all of them are in the list, ${prefs ? "ranked by the nice-to-haves" : "newest listing first"} (don't call them matches of anything).`;
  }
  return `${t.confirmed} of ${t.inArea} active ${r.intent === "rent" ? "rentals" : "for-sale listings"} ${r.areaLabel} are CONFIRMED on every must-have (lead with this number).`
    + (t.unchecked ? ` ${t.unchecked} more haven't been checked yet${recordMust.length ? ` (${recordMust.join(", ")} come from public records, looked up one home at a time for the homes shown)` : ""}; they are not matches, so don't call them that.` : "")
    + (unverified ? ` ${unverified} more pass what's known but have a must-have we couldn't verify (unknown is not a pass; say so).` : "")
    + ` ${t.nearMisses} homes miss exactly one must-have.`;
}

/** How a named place was drawn, when that isn't what its name alone suggests. */
function searchArea(r: SearchResult): string[] {
  if (!r.area?.note) return [];
  return [`Search area: ${r.area.note}${r.area.circle ? " Say so; the user can ask for a different distance." : ""}`];
}

/**
 * RentCast returns records in its own order (by city, then address), so for a big place or district
 * the records it can return may all lie outside it. That's "couldn't see", never "none fit".
 */
export function offMarketUnreached(r: SearchResult): boolean {
  const off = r.source.offMarket;
  return !!off && off.truncated && off.count === 0 && (off.fetched ?? 0) > 0;
}

function notOnTheMarketHeadline(r: SearchResult): string[] {
  const t = r.totals.offMarket;
  const off = r.source.offMarket;
  if (off && offMarketUnreached(r)) {
    return [`Homes NOT ON THE MARKET couldn't be checked here: this area has ${off.totalAvailable} homes on record around it, and none of the ${off.fetched} the records provider returns fall inside it. Don't say none fit. Tell the user, and offer to look at homes not on the market in one ZIP or a small radius inside the area (e.g. within half a mile of a street or landmark they like).`];
  }
  return t ? [`Also ${t.matches} of ${t.inArea} homes NOT ON THE MARKET (public records) miss no hard filter, ${t.confirmed} confirmed on every one; see the not-on-the-market list below.`] : [];
}

/** Every criterion as the server understood it, including the ones it declined or can't check. */
function ledgerAsRead(r: SearchResult): string[] {
  return [
    "Criteria ledger as interpreted (tier/mode | how it's checked):",
    ...r.ledger.map((c) => c.declined
      ? `- DECLINED "${c.label}": ${c.note} Tell the user this plainly.`
      : `- [${c.tier}/${c.mode}] ${c.label}${c.method ? ` | ${c.method}` : ""}${c.note ? ` | NOTE: ${c.note}` : ""}`),
  ];
}

/** Cheapest, largest, closest across every match, so superlatives aren't answered from the top ten. */
function bestAcrossAllMatches(r: SearchResult): string[] {
  if (!r.extremes.length || r.totals.matches <= 3) return [];
  return [
    `Best across ALL ${r.totals.matches} matches (use these for "which is cheapest / shortest / closest" questions, not just the top list):`,
    ...r.extremes.map((x) => `- ${x.label}: ${x.homes.map((h) => `${h.address} (id ${h.id}) ${h.value}`).join("; ")}`),
  ];
}

function topMatches(r: SearchResult, home: HomeWording): string[] {
  if (!r.results.length) return ["No homes pass every hard filter."];
  const sorted = r.sort.sort === "fit" ? "by fit" : `sorted by ${r.sort.label} (the user or you asked for this order; homes confirmed on every must-have come first)`;
  return [
    `Top ${Math.min(r.results.length, 10)} matches ${sorted}${r.results.some((h) => h.units) ? " (units in one building are one entry)" : ""}:`,
    ...r.results.slice(0, 10).map((h, i) => {
      // What the listing itself states is in the facts; receipts are for everything else.
      const ev = home.receipts(h, (c) => c.check.kind !== "field");
      const missedPrefs = h.receipts.filter((x) => x.status === "missed").map((x) => home.criterion(x)?.label);
      return `${i + 1}. ${h.address}, ${h.city ?? ""} (id ${h.id}): ${home.facts(h)}; fit ${h.fit}${missedPrefs.length ? `; misses nice-to-haves: ${missedPrefs.join(", ")}` : ""}${ev.length ? `; ${ev.join("; ")}` : ""}${home.priceContext(h)}${home.units(h)}`;
    }),
  ];
}

function nearMisses(r: SearchResult, home: HomeWording): string[] {
  if (!r.nearMisses.length) return [];
  return [
    "Near misses (each misses exactly one hard filter):",
    ...r.nearMisses.map((h) => `- ${h.address}, ${h.city ?? ""} (id ${h.id}): ${home.facts(h)}; misses "${h.nearMiss!.label}": ${h.nearMiss!.gap ?? h.nearMiss!.evidence}${home.priceContext(h)}${home.units(h)}`),
  ];
}

function notOnTheMarket(r: SearchResult, home: HomeWording): string[] {
  if (!r.offMarket.length) return [];
  return [
    "Not on the market (public records; can't be bought or rented today, but fit and could be watched or approached; an estimate is never an asking price):",
    ...r.offMarket.slice(0, 8).map((h) => {
      // A listed field that's met is already in the facts; one that's unknown or missed (no asking price) is worth saying.
      const ev = home.receipts(h, (c, x) => x.status !== "met" || c.check.kind !== "field");
      return `- ${h.address}, ${h.city ?? ""} (id ${h.id}): ${home.facts(h)}${ev.length ? `; ${ev.join("; ")}` : ""}${home.units(h)}`;
    }),
  ];
}

/** Few homes: what would open the list up. Plenty: what would narrow it, and not to suggest loosening. */
function waysToChangeTheList(r: SearchResult): string[] {
  if (r.relaxations.length) {
    return ["What would open this up (real counts from this search):", ...r.relaxations.map((x) => `- ${x.label}: +${x.adds}${x.atLeast ? " or more" : ""} homes${x.unverified ? ` confirmed, plus ${x.unverified} not yet verified on another must-have` : ""}`)];
  }
  if (r.results.length < SCARCE_BELOW) return [];
  return [
    `Plenty of homes fit (${r.totals.matches}), so don't suggest loosening anything. To reorder the list, call search_homes again with sort (price_low, price_high, newest, largest, closest), or the user can use the Sort control in the widget.`,
    ...(r.narrowings.length
      ? ["What would narrow this down (real counts from this search; one tap in the widget applies it):", ...r.narrowings.map((x) => `- ${x.label}: ${x.keeps} of ${x.of} still fit`)]
      : ["For a shorter list, suggest making a nice-to-have a must-have or adding a criterion."]),
  ];
}

/** When the area had more homes than could be fetched, say so and how to see them all. */
function coverage(r: SearchResult): string[] {
  const lines: string[] = [];
  const off = r.source.offMarket;
  const aroundAPlace = r.source.fetchedAround != null;
  if (off?.truncated && !offMarketUnreached(r)) lines.push(aroundAPlace
    ? `Coverage: only part of the ${off.totalAvailable} homes on record around this place could be fetched, so some homes in it may be missing. Use a ZIP or a smaller place to see every home.`
    : `Coverage: checked ${off.count} of ${off.totalAvailable} homes on record in this area. Use a ZIP or a smaller radius to see every home.`);
  if (r.source.truncated) lines.push(aroundAPlace
    ? `Coverage: only ${r.source.fetchedAround} of the ${r.source.totalAvailable} active listings around this place could be fetched, so some homes in it may be missing. Use a ZIP or a smaller place for full coverage.`
    : `Coverage: checked ${r.totals.inArea} of ${r.source.totalAvailable} active listings in this area. Narrow the area (ZIP or radius) for full coverage.`);
  return lines;
}

function replyStyle(r: SearchResult): string {
  const suggest = r.relaxations.length ? "the most useful trade-off with its count"
    : r.narrowings.length ? "the most useful way to narrow the list, with its count"
    : "one way to narrow or reorder the list if it's long";
  return `REPLY STYLE: the user already sees the HomesCafe widget with every home on a map, photos, receipts and editable criteria. Reply in a few sentences: 2-3 standout homes and why (from the receipts and price context), ${suggest}, and anything declined or not yet verified. Price context compares asking $/sqft with other listings in this search; it is not an appraisal, so don't call a home underpriced or a deal, say 'below the median $/sqft for similar listings here'. Don't rebuild the results as cards, tables or a map, and don't describe neighborhoods beyond what these results say.
FOLLOW-UPS: to compare homes from this list, call compare_homes with their ids (it shows them side by side in the widget, with receipts); don't write your own comparison table. For more about one home, call get_home_details with its id. Both are served from this search, so they're quick. HomesCafe has no crime or safety data: don't offer it as a way to narrow the search, and don't call an area safe or unsafe.`;
}

type HomeWording = ReturnType<typeof homeWording>;

/** How one home reads on a line: its price (never an estimate passed off as one), its facts, its receipts. */
function homeWording(r: SearchResult) {
  const byId = new Map(r.ledger.map((c) => [c.id, c]));
  const price = (n?: number) => (n == null ? "price n/a" : r.intent === "rent" ? `$${n.toLocaleString()}/mo` : `$${n.toLocaleString()}`);
  const priceOf = (h: HomeCard) => !h.offMarket ? price(h.price)
    : h.estimate ? `NOT ON THE MARKET, est. ${price(h.estimate.value)} (automated estimate)`
    : `NOT ON THE MARKET${h.lastSale ? `, last sold ${price(h.lastSale.price)} in ${h.lastSale.date.slice(0, 4)}` : ""}`;
  return {
    criterion: (x: Receipt) => byId.get(x.criterionId),
    facts: (h: HomeCard) => [priceOf(h), h.bedrooms != null ? `${h.bedrooms}bd` : null, h.bathrooms != null ? `${h.bathrooms}ba` : null, h.squareFootage ? `${h.squareFootage.toLocaleString()} sqft` : null, h.yearBuilt ? `built ${h.yearBuilt}` : null].filter(Boolean).join(", "),
    /** "label: status (evidence)" for each checked criterion that `worthSaying` keeps. */
    receipts: (h: HomeCard, worthSaying: (c: Criterion, x: Receipt) => boolean) => h.receipts.flatMap((x) => {
      const c = byId.get(x.criterionId);
      return c && !c.declined && c.check.kind !== "other" && worthSaying(c, x) ? [`${c.label}: ${x.status} (${x.evidence})`] : [];
    }),
    priceContext: (h: HomeCard) => { const t = !h.units && h.priceContext && priceContextText(h.priceContext, r.intent); return t ? `; price context: ${t}` : ""; },
    /** A building's units are one place to look at, so they share a line. */
    units: (h: HomeCard) => !h.units ? "" : `; ONE BUILDING, ${h.units.length} units in this group (treat as one place, not ${h.units.length} picks): ${h.units.map((u) => `${u.unit ?? u.address} ${priceOf(u)}, ${u.bedrooms ?? "?"}bd/${u.bathrooms ?? "?"}ba${u.squareFootage ? `, ${u.squareFootage.toLocaleString()} sqft` : ""} (id ${u.id})`).join("; ")}`,
  };
}
