import { compare, money, type Evaluated, type Receipt } from "./evaluate.ts";
import { isActive, nearWhat, type CheckSpec, type Criterion } from "./ledger.ts";

/**
 * "What would open this up": for each hard filter, how many more homes would
 * match if just that filter were loosened one natural step, or made a
 * nice-to-have. Counts are real: homes that miss only that filter.
 */
export type Relaxation = {
  criterionId: string;
  label: string;
  /** Homes it would add that are confirmed on every other must-have: what the headline count gains. */
  adds: number;
  /** Homes it would add whose other must-haves aren't verified yet (a garage not looked up). */
  unverified?: number;
  /** True when the listings fetch was narrowed by this filter, so more homes may exist. */
  atLeast?: boolean;
  /** Apply by replacing the criterion's check and label (step) or its mode (nice-to-have). */
  change: { check: CheckSpec; label: string } | { mode: "preference" };
};

/**
 * "What would narrow this down": the mirror of a relaxation, for when plenty of
 * homes fit. For each nice-to-have, how many of the homes that meet every
 * must-have would still fit if it became a must-have too. Counts are real: after
 * one tap, the headline number is `keeps`.
 */
export type Narrowing = {
  criterionId: string;
  label: string;
  /** Homes confirmed on every must-have that also meet this one, out of `of`. */
  keeps: number;
  of: number;
};

export type NearMiss = { criterionId: string; label: string; evidence: string; gap?: string };

type Step = { check: CheckSpec; label: string; passes: (v: number) => boolean };

// Epsilon: 750000 * 1.1 is 825000.0000000001, which must round to $825K, not $850K.
const up = (n: number, to: number) => Math.ceil(n / to - 1e-9) * to;
const down = (n: number, to: number) => Math.floor(n / to + 1e-9) * to;

function stepFor(c: Criterion, intent: "buy" | "rent"): Step | null {
  const k = c.check;
  switch (k.kind) {
    case "field": {
      if (typeof k.value !== "number" || k.op === "=" || k.op === "in") return null;
      const v = k.value;
      const mk = (value: number, label: string): Step => ({
        check: { ...k, value }, label, passes: (x) => compare(x, k.op as "<=" | ">=", value),
      });
      switch (k.field) {
        case "price":
          if (k.op === "<=") { const n = intent === "rent" ? up(v * 1.1, 100) : up(v * 1.1, 25_000); return mk(n, `Raise budget to ${intent === "rent" ? `$${n.toLocaleString()}/mo` : money(n)}`); }
          { const n = intent === "rent" ? down(v * 0.9, 100) : down(v * 0.9, 25_000); return mk(n, `Lower the minimum price to ${money(n)}`); }
        case "bedrooms": return k.op === ">=" && v > 0 ? mk(v - 1, `${v - 1}+ beds instead of ${v}+`) : null;
        case "bathrooms": return k.op === ">=" && v > 1 ? mk(v - 1, `${v - 1}+ baths instead of ${v}+`) : null;
        case "squareFootage": return k.op === ">=" ? mk(down(v * 0.9, 100), `${down(v * 0.9, 100).toLocaleString()}+ sqft`) : mk(up(v * 1.1, 100), `Up to ${up(v * 1.1, 100).toLocaleString()} sqft`);
        case "lotSize": return k.op === ">=" ? mk(down(v * 0.75, 500), `Lot ${down(v * 0.75, 500).toLocaleString()}+ sqft`) : null;
        case "yearBuilt": return k.op === ">=" ? mk(v - 10, `Built ${v - 10} or later`) : mk(v + 10, `Built ${v + 10} or earlier`);
        case "hoaFee": return k.op === "<=" ? mk(v === 0 ? 100 : up(v + 100, 50), `HOA up to $${v === 0 ? 100 : up(v + 100, 50)}/mo`) : null;
        case "daysOnMarket": return k.op === "<=" ? mk(Math.max(v * 2, v + 7), `Listed within ${Math.max(v * 2, v + 7)} days`) : null;
        case "pricePerSqft": return k.op === "<=" ? mk(up(v * 1.1, 10), `Up to $${up(v * 1.1, 10)}/sqft`) : null;
        default: return null;
      }
    }
    case "commute": {
      if (k.mode === "transit") return null;
      const n = k.maxMinutes + 10;
      return { check: { ...k, maxMinutes: n }, label: `Up to ${n} min ${k.mode === "drive" ? "drive" : k.mode === "bike" ? "by bike" : "walk"}`, passes: (x) => x <= n };
    }
    case "near": {
      const n = Math.round(k.withinMiles * 2 * 10) / 10;
      return { check: { ...k, withinMiles: n }, label: `${nearWhat(k)[0]!.toUpperCase()}${nearWhat(k).slice(1)} within ${n} mi`, passes: (x) => x <= n };
    }
    case "distance": {
      const n = Math.round(k.withinMiles * 1.5 * 10) / 10;
      return { check: { ...k, withinMiles: n }, label: `Within ${n} mi of ${k.to.split(",")[0]}`, passes: (x) => x <= n };
    }
    case "busyRoad": {
      const n = down(k.minFeet / 2, 50) || 50;
      return { check: { ...k, minFeet: n }, label: `At least ${n} ft from busy roads`, passes: (x) => x >= n };
    }
    case "payment": {
      const n = up(k.maxMonthly * 1.1, 100);
      return { check: { ...k, maxMonthly: n }, label: `Payment up to $${n.toLocaleString()}/mo`, passes: (x) => x <= n };
    }
    case "record": {
      if (k.feature === "garageSpaces" && (k.value ?? 1) > 1) return { check: { ...k, value: (k.value ?? 1) - 1 }, label: `${(k.value ?? 1) - 1}+ car garage`, passes: (x) => x >= (k.value ?? 1) - 1 };
      if (k.feature === "stories") return { check: { ...k, value: (k.value ?? 1) + 1 }, label: `Up to ${(k.value ?? 1) + 1} stories`, passes: (x) => x <= (k.value ?? 1) + 1 };
      if (k.feature === "propertyTax" && k.value != null && (k.op ?? "<=") === "<=") {
        const n = up(k.value * 1.2, 500);
        return { check: { ...k, value: n }, label: `Property tax up to $${n.toLocaleString()}/yr`, passes: (x) => x <= n };
      }
      return null;
    }
    default:
      return null;
  }
}

const receiptOf = (e: Evaluated, id: string): Receipt | undefined => e.receipts.find((r) => r.criterionId === id);

export function relaxations(rows: Evaluated[], ledger: Criterion[], intent: "buy" | "rent", narrowedBy: Set<string>): Relaxation[] {
  const out: Relaxation[] = [];
  for (const c of ledger.filter((x) => isActive(x) && x.mode === "filter")) {
    const solo = rows.filter((e) => e.misses.length === 1 && e.misses[0] === c.id);
    if (!solo.length) continue;
    const step = stepFor(c, intent);
    // A floor (a payment before tax) under the looser limit proves nothing: only whole figures are counted.
    const stepped = step ? solo.filter((e) => { const r = receiptOf(e, c.id); return r?.value != null && !r.atLeast && step.passes(r.value); }) : [];
    // Split into homes the headline would count and ones still waiting on another must-have.
    const counts = (rows: Evaluated[]) => {
      const sure = rows.filter((e) => e.unverified.length === 0).length;
      return { adds: sure, ...(rows.length > sure ? { unverified: rows.length - sure } : {}) };
    };
    if (step && stepped.length > 0) out.push({ criterionId: c.id, label: step.label, ...counts(stepped), change: { check: step.check, label: relabel(c, step.check, intent) } });
    if (!step || stepped.length < solo.length) {
      out.push({ criterionId: c.id, label: `Make "${c.label}" a nice-to-have`, ...counts(solo), atLeast: narrowedBy.has(c.id) || undefined, change: { mode: "preference" } });
    }
  }
  return out.sort((a, b) => b.adds - a.adds || (b.unverified ?? 0) - (a.unverified ?? 0)).slice(0, 6);
}

const numberOf = (k: CheckSpec): number | undefined =>
  k.kind === "field" && typeof k.value === "number" ? k.value
    : k.kind === "commute" ? k.maxMinutes
    : k.kind === "near" || k.kind === "distance" ? k.withinMiles
    : k.kind === "busyRoad" ? k.minFeet
    : k.kind === "payment" ? k.maxMonthly
    : k.kind === "record" ? k.value : undefined;

const isDigit = (ch: string | undefined) => ch != null && ch >= "0" && ch <= "9";

/** Rewrites the user's label for a loosened value: "Under $750K" -> "Under $825K", "3+ beds" -> "2+ beds". */
export function relabel(c: Criterion, next: CheckSpec, intent: "buy" | "rent"): string {
  const from = numberOf(c.check), to = numberOf(next);
  if (from == null || to == null) return c.label;
  const isPrice = c.check.kind === "field" && c.check.field === "price";
  const nice = isPrice ? (intent === "rent" ? `$${to.toLocaleString()}` : money(to)) : to.toLocaleString();
  const forms = isPrice
    ? [money(from), `$${from.toLocaleString()}`, money(from).slice(1), from.toLocaleString(), String(from), `${Math.round(from / 1000)}k`]
    : [from.toLocaleString(), String(from)];
  const lower = c.label.toLowerCase();
  for (const f of forms) {
    const i = lower.indexOf(f.toLowerCase());
    if (i < 0 || isDigit(c.label[i + f.length]) || isDigit(c.label[i - 1])) continue;
    // Keep the label's own "$" when the matched form didn't include it.
    const replacement = isPrice && c.label[i - 1] === "$" ? nice.slice(1) : nice;
    return c.label.slice(0, i) + replacement + c.label.slice(i + f.length);
  }
  const unit = next.kind === "commute" ? " min" : next.kind === "near" || next.kind === "distance" ? " mi" : next.kind === "busyRoad" ? " ft" : next.kind === "payment" ? "/mo" : "";
  return `${c.label} (${next.kind === "busyRoad" ? "at least" : "up to"} ${next.kind === "payment" ? "$" : ""}${nice}${unit})`;
}

/** How far a near miss is from passing, in words, or undefined when it isn't numeric. */
export function gapText(c: Criterion, r: Receipt | undefined, intent: "buy" | "rent"): string | undefined {
  const v = r?.value;
  if (v == null) return undefined;
  const k = c.check;
  switch (k.kind) {
    case "field": {
      if (typeof k.value !== "number") return undefined;
      const d = Math.abs(v - k.value);
      if (k.field === "price") return `${intent === "rent" ? `$${Math.round(d).toLocaleString()}/mo` : money(d)} ${k.op === "<=" ? "over budget" : "under minimum"}`;
      if (k.field === "bedrooms") return `${d} bed${d === 1 ? "" : "s"} short`;
      if (k.field === "bathrooms") return `${d} bath${d === 1 ? "" : "s"} short`;
      if (k.field === "squareFootage") return `${Math.round(d).toLocaleString()} sqft ${k.op === ">=" ? "short" : "over"}`;
      if (k.field === "yearBuilt") return `built ${d} year${d === 1 ? "" : "s"} ${k.op === ">=" ? "earlier" : "later"}`;
      if (k.field === "hoaFee") return `HOA $${d}/mo over`;
      return undefined;
    }
    case "commute": return `${Math.max(1, Math.round(v - k.maxMinutes))} min over`;
    case "near":
    case "distance": {
      // A home just past the line would read "0.0 mi farther" in miles; say it in feet.
      const d = v - k.withinMiles;
      return d < 0.1 ? `${Math.max(50, Math.round((d * 5280) / 50) * 50)} ft farther` : `${d.toFixed(1)} mi farther`;
    }
    case "busyRoad": return `${Math.round((k.minFeet - v) / 10) * 10} ft closer to a busy road`;
    case "payment": return `${r?.atLeast ? "at least " : ""}$${Math.max(1, Math.round(v - k.maxMonthly)).toLocaleString()}/mo over`;
    case "record": return k.feature === "propertyTax" && k.value != null && v > k.value ? `$${Math.round(v - k.value).toLocaleString()}/yr over` : undefined;
    default: return undefined;
  }
}

/** Relative size of a miss, for ordering near misses (smaller is closer). */
export function gapRatio(c: Criterion, r: Receipt | undefined): number {
  const v = r?.value;
  const k = c.check;
  const t = k.kind === "field" && typeof k.value === "number" ? k.value
    : k.kind === "commute" ? k.maxMinutes
    : k.kind === "near" || k.kind === "distance" ? k.withinMiles
    : k.kind === "busyRoad" ? k.minFeet
    : k.kind === "payment" ? k.maxMonthly : undefined;
  if (v == null || t == null || t === 0) return 1;
  return Math.abs(v - t) / Math.abs(t);
}

export function narrowings(matches: Evaluated[], ledger: Criterion[]): Narrowing[] {
  const confirmed = matches.filter((e) => e.misses.length === 0 && e.unverified.length === 0);
  const out: (Narrowing & { weight: number })[] = [];
  for (const c of ledger.filter((x) => isActive(x) && x.mode === "preference")) {
    const got = confirmed.map((e) => receiptOf(e, c.id));
    // Not looked up for every home yet (records are fetched for the homes shown): the count would be a guess.
    if (got.some((r) => !r || r.unchecked)) continue;
    const keeps = got.filter((r) => r!.status === "met").length;
    // Keeping every home narrows nothing; keeping none is a dead end, not a shortlist.
    if (keeps === 0 || keeps === confirmed.length) continue;
    out.push({ criterionId: c.id, label: `Make "${c.label}" a must-have`, keeps, of: confirmed.length, weight: c.weight });
  }
  // What the user stressed most comes first; then whichever cuts the list furthest.
  return out.sort((a, b) => b.weight - a.weight || a.keeps - b.keeps).slice(0, 4).map(({ weight: _w, ...n }) => n);
}
