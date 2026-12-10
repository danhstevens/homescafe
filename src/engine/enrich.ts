import { withTimeout } from "../cache.ts";
import type { Listing } from "../data/rentcast.ts";
import { geocode, type Place } from "../data/geocode.ts";
import { travelMinutes } from "../data/routing.ts";
import { floodStatus } from "../data/flood.ts";
import { nearestBusyRoad } from "../data/roads.ts";
import { nearestPlaces, PLACE_CATEGORIES, placesAreLocal } from "../data/places.ts";
import { describeDistricts, districtsAt, matchDistricts, type District } from "../data/districts.ts";
import { compass, fmtMiles, haversine, M_PER_FOOT, M_PER_MILE, type LatLng } from "../geo.ts";
import { commuteMethod, isActive, nearMethod, RUSH_HOUR_FACTOR, type CheckOf, type Criterion } from "./ledger.ts";
import type { ComputedReceipts, Receipt } from "./evaluate.ts";

/**
 * Runs the computed-tier checks (commute, places, distance, flood, busy roads, school district) for
 * a set of listings. Each check pulls area data in bulk and tests homes locally.
 * Checks share a time budget; one that runs over keeps going in the background
 * (filling the cache) and its homes read "still loading" instead of a guess.
 */
export type Enrichment = {
  computed: ComputedReceipts;
  /** Evidence to show when a check couldn't run for a home. */
  pending: Map<string, string>;
  /** Resolved method text, e.g. naming the geocoded destination. */
  methods: Map<string, string>;
  anchors: Map<string, Place>;
  /** For a chain ("near a Trader Joe's"): the branch nearest each home, by criterion id, then home id. */
  branches: Map<string, Map<string, Place>>;
};

const COMPUTED_KINDS = new Set(["commute", "near", "distance", "flood", "busyRoad", "schoolDistrict"]);
const SOURCE: Record<string, string> = {
  commute: "routing", near: "OpenStreetMap places", distance: "the map", flood: "FEMA flood maps", busyRoad: "Census road data", schoolDistrict: "Census school district boundaries",
};

/** Search radius for a "near" check: wide enough to price a 2x relaxation. */
export const nearSearchMiles = (withinMiles: number) => Math.min(25, Math.max(withinMiles * 2.5, withinMiles + 1));
/** How far a chain is looked for before saying it isn't mapped around here. */
export const CHAIN_SEARCH_MILES = 25;
/** Commute relaxation step, so routing covers it. */
export const COMMUTE_STEP = 10;

const pt = (l: Listing): LatLng => ({ lat: l.latitude!, lng: l.longitude! });
const round = (n: number) => Math.round(n);

export function needsEnrichment(ledger: Criterion[]) {
  return ledger.some((c) => isActive(c) && COMPUTED_KINDS.has(c.check.kind));
}

export async function enrich(listings: Listing[], ledger: Criterion[], focus: LatLng | undefined, budgetMs: number): Promise<Enrichment> {
  const out: Enrichment = { computed: new Map(), pending: new Map(), methods: new Map(), anchors: new Map(), branches: new Map() };
  const crits = ledger.filter((c) => isActive(c) && COMPUTED_KINDS.has(c.check.kind));
  if (!crits.length || !listings.length) return out;

  const done = new Set<string>();
  const jobs = crits.map((c) => {
    const t0 = performance.now();
    return run(c, listings, focus, out)
      .then(() => console.log(`enrich ${c.check.kind} ${listings.length} homes ${Math.round(performance.now() - t0)}ms`))
      .catch((err) => {
        console.error(`enrich ${c.check.kind} failed:`, err instanceof Error ? err.message : err);
        out.pending.set(c.id, `Couldn't reach ${SOURCE[c.check.kind]} right now`);
      })
      .finally(() => done.add(c.id));
  });
  await Promise.race([Promise.all(jobs), Bun.sleep(budgetMs)]);
  for (const c of crits) {
    if (done.has(c.id)) continue;
    const got = out.computed.get(c.id)?.size ?? 0;
    out.pending.set(c.id, got
      ? `Still checking ${SOURCE[c.check.kind]}: ${got.toLocaleString()} of ${listings.length.toLocaleString()} homes done; ask again in a minute for the rest`
      : `Still loading ${SOURCE[c.check.kind]} for this area; ask again in a minute`);
  }
  // Copy what's in so far: a job that finishes late must not change a result we've already returned.
  const snapshot: Enrichment = { computed: new Map([...out.computed].map(([id, m]) => [id, new Map(m)])), pending: out.pending, methods: out.methods, anchors: out.anchors, branches: new Map([...out.branches].map(([id, m]) => [id, new Map(m)])) };
  return snapshot;
}

async function run(c: Criterion, listings: Listing[], focus: LatLng | undefined, out: Enrichment): Promise<void> {
  const receipts = new Map<string, Receipt>();
  out.computed.set(c.id, receipts); // visible as it fills, so a slow check can return partial results
  const put = (l: Listing, status: Receipt["status"], evidence: string, value?: number) =>
    receipts.set(l.id, { criterionId: c.id, status, evidence, value });
  const check = c.check;

  switch (check.kind) {
    case "commute": {
      if (check.mode === "transit") {
        // No transit times, so the receipt stays unknown; it names the nearest station so it isn't a dead end.
        // Kept short: a slow lookup must not make "can't be checked" read as "still checking".
        const stations = await withTimeout(nearestPlaces(listings.map(pt), "rail_station", 5 * M_PER_MILE), 4000, "rail stations").catch(() => null);
        if (!stations) { out.computed.delete(c.id); return; }
        listings.forEach((l, i) => {
          const hit = stations[i];
          put(l, "unknown", `Transit times aren't available. ${hit ? `Nearest rail station: ${hit.name}, ${fmtMiles(hit.meters)} straight line` : "No rail station mapped within 5 mi"} (OpenStreetMap)`);
        });
        return;
      }
      const dest = await geocode(check.to, focus);
      if (!dest) { out.pending.set(c.id, `Couldn't find "${check.to}" on the map`); return; }
      out.anchors.set(c.id, dest);
      out.methods.set(c.id, commuteMethod(check, dest.label));
      await commute(check, dest, listings, put);
      break;
    }
    case "distance": {
      const dest = await geocode(check.to, focus);
      if (!dest) { out.pending.set(c.id, `Couldn't find "${check.to}" on the map`); return; }
      out.anchors.set(c.id, dest);
      out.methods.set(c.id, `Straight-line distance to ${dest.label} (OpenStreetMap)`);
      for (const l of listings) {
        const mi = haversine(pt(l), dest) / M_PER_MILE;
        put(l, mi <= check.withinMiles ? "met" : "missed", `${fmtMiles(mi * M_PER_MILE)} away, straight line`, mi);
      }
      break;
    }
    case "near": {
      let searchMi = nearSearchMiles(check.withinMiles);
      const label = PLACE_CATEGORIES[check.place].label;
      const what = check.name ? `${label} named "${check.name}"` : label;
      const points = listings.map(pt);
      let res = await nearestPlaces(points, check.place, searchMi * M_PER_MILE, check.name);
      if (check.name && !res.some(Boolean)) {
        // No branch near any home. Before failing them all, find out whether the name is mapped
        // around here at all: a typo, or a chain OpenStreetMap files under another kind of place,
        // is something we can't check, not something every home misses. The wide look is free
        // from the national extract; without it, it would be dozens of Overpass requests.
        if (searchMi < CHAIN_SEARCH_MILES && placesAreLocal(points, CHAIN_SEARCH_MILES * M_PER_MILE)) {
          searchMi = CHAIN_SEARCH_MILES;
          res = await nearestPlaces(points, check.place, searchMi * M_PER_MILE, check.name);
        }
        if (!res.some(Boolean)) {
          const none = `No ${what} is mapped within ${fmtMiles(searchMi * M_PER_MILE)} of these homes (OpenStreetMap)`;
          out.methods.set(c.id, `${none}, so this can't be checked. It may be spelled differently, or mapped as another kind of place`);
          for (const l of listings) put(l, "unknown", `${none}, so this can't be checked`);
          break;
        }
      }
      if (check.name) out.methods.set(c.id, nearMethod(check, [...new Set(res.flatMap((hit) => (hit ? [hit.name] : [])))].sort().slice(0, 4)));
      const branches = new Map<string, Place>();
      if (check.name) out.branches.set(c.id, branches);
      listings.forEach((l, i) => {
        const hit = res[i];
        if (!hit) return put(l, "missed", `No ${what} mapped within ${fmtMiles(searchMi * M_PER_MILE)} (OpenStreetMap)`);
        const mi = hit.meters / M_PER_MILE;
        // A chain's branches share a name, so the direction says which one (and the map marks it).
        const where = hit.meters < 1 ? "inside its mapped outline" : `${fmtMiles(hit.meters)}${check.name ? ` ${compass(pt(l), hit.at)},` : ""} straight line`;
        if (check.name) branches.set(l.id, { label: hit.name, ...hit.at });
        put(l, mi <= check.withinMiles ? "met" : "missed", `${hit.name}, ${where} (OpenStreetMap)`, mi);
      });
      break;
    }
    case "flood": {
      const res = await floodStatus(listings.map(pt));
      listings.forEach((l, i) => {
        const s = res[i]!;
        switch (s.kind) {
          case "high": return put(l, "missed", `In FEMA high-risk flood zone ${s.zone} (FEMA NFHL)`);
          case "moderate": return put(l, check.avoid === "moderate" ? "missed" : "met", `Zone ${s.zone}, moderate risk (0.2% annual chance), outside the high-risk zone (FEMA NFHL)`);
          case "minimal": return put(l, "met", `Outside mapped flood zones, panel ${s.panel} (FEMA NFHL)`);
          case "unmapped": return put(l, "unknown", "No FEMA flood map covers this spot");
        }
      });
      break;
    }
    case "busyRoad": {
      const minM = check.minFeet * M_PER_FOOT;
      const res = await nearestBusyRoad(listings.map(pt), minM);
      listings.forEach((l, i) => {
        const hit = res[i];
        if (!hit) return put(l, "met", `No highway or major road within ${Math.round(check.minFeet).toLocaleString()} ft (Census TIGER)`);
        const ft = hit.meters / M_PER_FOOT;
        put(l, "missed", `${Math.round(ft / 10) * 10} ft from ${hit.name || `a ${hit.kind}`} (Census TIGER)`, ft);
      });
      break;
    }
    case "schoolDistrict": {
      const res = await districtsAt(listings.map(pt));
      const here = new Map<string, District>();
      for (const d of res.flat()) here.set(`${d.level}:${d.geoid}`, d);
      const wanted = new Set(matchDistricts(check.name, [...here.values()]).map((d) => `${d.level}:${d.geoid}`));
      const names = (keys: Iterable<string>) => [...keys].map((k) => here.get(k)!.name).sort().join("; ");
      // Say which district the name was read as, or that none here has it, so a wrong name can be corrected.
      if (wanted.size) out.methods.set(c.id, `Census Bureau school district boundaries, counting ${names(wanted)}; a district, not a school's attendance zone or a rating`);
      else if (here.size) out.methods.set(c.id, `Census Bureau school district boundaries. No district named "${check.name}" covers these homes; the districts here are ${names(here.keys())}`);
      listings.forEach((l, i) => {
        const ds = res[i]!;
        if (!ds.length) return put(l, "unknown", "No school district boundary is mapped at this spot (Census Bureau)");
        put(l, ds.some((d) => wanted.has(`${d.level}:${d.geoid}`)) ? "met" : "missed", `In ${describeDistricts(ds)} (Census Bureau boundaries)`);
      });
      break;
    }
    default:
      return;
  }
}

// Upper bounds on straight-line speed (routes are never shorter than a straight line),
// so distance / speed is a safe lower bound on travel time.
const MAX_SPEED_MPS = { drive: 36, bike: 7, walk: 2 };

async function commute(
  check: CheckOf<"commute">, dest: Place, listings: Listing[],
  put: (l: Listing, s: Receipt["status"], ev: string, v?: number) => void,
) {
  const mode = check.mode as "drive" | "bike" | "walk";
  const factor = mode === "drive" && check.rushHour ? RUSH_HOUR_FACTOR : 1;
  const ceiling = check.maxMinutes + COMMUTE_STEP;
  // Homes provably too far are settled without routing them.
  const toRoute: { l: Listing; m: number }[] = [];
  for (const l of listings) {
    const m = haversine(pt(l), dest);
    const lb = (m / MAX_SPEED_MPS[mode] / 60) * factor;
    if (lb > ceiling) put(l, "missed", `At least ${round(lb)} min: ${fmtMiles(m)} away in a straight line`, lb);
    else toRoute.push({ l, m });
  }
  // Closest first: if routing is slow, the homes most likely to qualify are done first.
  toRoute.sort((a, b) => a.m - b.m);
  const settle = (l: Listing, free: number | null | undefined) => {
    if (free === undefined) return put(l, "unknown", "Routing service didn't answer for this home; ask again in a minute");
    if (free === null) return put(l, "unknown", "No route found");
    const est = free * factor;
    const ok = est <= check.maxMinutes;
    const ev = factor !== 1
      ? `~${round(est)} min at rush hour (${round(free)} min free-flow × ${RUSH_HOUR_FACTOR}, estimate)`
      : `${round(free)} min ${mode === "drive" ? "drive, free-flow" : mode === "bike" ? "by bike" : "walk"} (OSRM)`;
    put(l, ok ? "met" : "missed", ev, est);
  };
  const mins = await travelMinutes(toRoute.map((r) => pt(r.l)), dest, mode, (i, m) => settle(toRoute[i]!.l, m));
  toRoute.forEach((r, i) => { if (mins[i] === undefined) settle(r.l, undefined); });
}
