import { z } from "zod";
import { PLACE_CATEGORIES, PLACE_KEYS } from "../data/places.ts";
import { termsText } from "./payment.ts";
import { criterionText, screenCriterion, SECOND_OPINION_DECLINED, type Declined } from "./fairhousing.ts";

/** Listing fields a "listed"-tier criterion can test directly. */
export const LISTED_FIELDS = [
  "price",
  "bedrooms",
  "bathrooms",
  "squareFootage",
  "lotSize",
  "yearBuilt",
  "hoaFee",
  "daysOnMarket",
  "pricePerSqft",
  "propertyType",
] as const;
export type ListedField = (typeof LISTED_FIELDS)[number];

export const PROPERTY_TYPES = ["Single Family", "Condo", "Townhouse", "Manufactured", "Multi-Family", "Apartment", "Land"] as const;

/**
 * Features a public record describes in words (style "Ranch", view "Mountain"), checked
 * against the values the user would accept. Counties differ in what they record, so a
 * record that says nothing is unknown, not "none".
 */
export const RECORD_DESCRIBED = ["style", "exterior", "roof", "view", "heating", "cooling", "garageType", "poolType", "foundation"] as const;
export type RecordDescribed = (typeof RECORD_DESCRIBED)[number];
export const isDescribed = (f: string): f is RecordDescribed => (RECORD_DESCRIBED as readonly string[]).includes(f);

export const RECORD_FEATURES = ["garage", "garageSpaces", "pool", "fireplace", "centralAir", "stories", "propertyTax", ...RECORD_DESCRIBED] as const;
export type RecordFeature = (typeof RECORD_FEATURES)[number];

const FieldCheck = z.object({
  kind: z.literal("field"),
  field: z.enum(LISTED_FIELDS),
  op: z.enum(["<=", ">=", "=", "in"]),
  value: z.union([z.number(), z.string().max(40), z.array(z.string().max(40)).max(10)]),
});

const RecordCheck = z.object({
  kind: z.literal("record"),
  feature: z.enum(RECORD_FEATURES),
  has: z.boolean().optional().describe("true = must have or be (default), false = must not"),
  op: z.enum([">=", "<="]).optional().describe("garageSpaces / stories / propertyTax only"),
  value: z.number().min(0).max(1_000_000).optional().describe("garageSpaces / stories (e.g. stories <= 1 for single-story) / propertyTax (dollars per year)"),
  is: z.array(z.string().min(2).max(40)).min(1).max(12).optional()
    .describe("style / exterior / roof / view / heating / cooling / garageType / poolType / foundation only: the recorded values that count, e.g. view is [\"Mountain\"]"),
}).superRefine((c, ctx) => {
  if (isDescribed(c.feature) && !c.is?.length) ctx.addIssue({ code: "custom", path: ["is"], message: `record feature "${c.feature}" needs "is": the recorded values that count, e.g. ["Brick"]` });
  if (c.feature === "propertyTax" && c.value == null) ctx.addIssue({ code: "custom", path: ["value"], message: 'record feature "propertyTax" needs "value": dollars per year' });
});

const CommuteCheck = z.object({
  kind: z.literal("commute"),
  to: z.string().min(2).max(120).describe("Destination to geocode, specific with city and state, e.g. 'Union Station, Denver, CO'"),
  maxMinutes: z.number().min(1).max(180),
  mode: z.enum(["drive", "bike", "walk", "transit"]).default("drive"),
  rushHour: z.boolean().default(false).describe("true if the user mentioned rush hour / peak / morning commute"),
});

const NearCheck = z.object({
  kind: z.literal("near"),
  place: z.enum(PLACE_KEYS),
  withinMiles: z.number().min(0.05).max(25),
  name: z.string().trim().min(2).max(60).optional()
    .describe("A chain or brand of this place type, when the user named one: any branch counts. The short name people say: \"Trader Joe's\", \"Whole Foods\", \"Starbucks\", \"CVS\""),
});

/** What a near check looks for, in words: the chain when one is named, else the kind of place. */
export const nearWhat = (c: CheckOf<"near">) => c.name ?? PLACE_CATEGORIES[c.place].label;

const DistanceCheck = z.object({
  kind: z.literal("distance"),
  to: z.string().min(2).max(120).describe("A specific named place to geocode, with city and state"),
  withinMiles: z.number().min(0.05).max(100),
});

const PaymentCheck = z.object({
  kind: z.literal("payment"),
  maxMonthly: z.number().min(100).max(100_000).describe("The most the user wants to pay per month, in dollars"),
  downPercent: z.number().min(0).max(100).optional().describe("Down payment, percent of the price. Only if the user said; otherwise 20 is assumed"),
  ratePercent: z.number().min(0).max(25).optional().describe("Mortgage interest rate, percent. Only if the user said; otherwise the server assumes one and says so"),
  termYears: z.number().int().min(5).max(40).optional().describe("Loan term. Only if the user said; otherwise 30"),
});

const FloodCheck = z.object({
  kind: z.literal("flood"),
  avoid: z.enum(["high", "moderate"]).default("high").describe("high = outside FEMA high-risk zones (A/V); moderate = also outside 0.2% zones"),
});

const BusyRoadCheck = z.object({
  kind: z.literal("busyRoad"),
  minFeet: z.number().min(50).max(5000).default(500).describe("Minimum distance from highways and major roads"),
});

const SchoolDistrictCheck = z.object({
  kind: z.literal("schoolDistrict"),
  name: z.string().min(2).max(120).describe("The district the user named, spelled out: 'Cherry Creek', 'Austin Independent', 'Los Angeles Unified' (not AISD or LAUSD)"),
});

/** Judged criteria, or anything we can't check yet. Kept so the user sees we heard it. */
const OtherCheck = z.object({
  kind: z.literal("other"),
  description: z.string().max(200).optional(),
});

export const CheckSpec = z.discriminatedUnion("kind", [FieldCheck, RecordCheck, PaymentCheck, CommuteCheck, NearCheck, DistanceCheck, FloodCheck, BusyRoadCheck, SchoolDistrictCheck, OtherCheck]);
export type CheckSpec = z.infer<typeof CheckSpec>;
export type CheckOf<K extends CheckSpec["kind"]> = Extract<CheckSpec, { kind: K }>;

export const CriterionInput = z.object({
  id: z.string().max(40).optional(),
  label: z.string().min(1).max(120).describe("User-facing wording, e.g. 'Under $750K' or 'Quiet street'"),
  tier: z.enum(["listed", "computed", "judged"]),
  mode: z.enum(["filter", "preference"]).default("preference")
    .describe("filter only if the user said must / at least / no more than / under; otherwise preference"),
  weight: z.number().min(1).max(5).optional().describe("Preferences only. 1-5, default 2"),
  check: CheckSpec,
  proxy: z.string().max(160).optional().describe("For judged criteria checked through a proxy, what the proxy is"),
});
export type CriterionInput = z.infer<typeof CriterionInput>;

export type Criterion = Omit<CriterionInput, "id" | "mode" | "weight"> & {
  id: string;
  mode: "filter" | "preference";
  weight: number;
  /** How the server checks it (source and method), shown in the ledger. */
  method?: string;
  /** Why it can't be checked, or a caveat; shown in the ledger. */
  note?: string;
  /** Fair-housing decline: kept visible, never applied. */
  declined?: boolean;
};

/** Checks that read a home's public record, which costs a lookup per home and so runs only for the homes shown. */
export const usesRecords = (c: CheckSpec) => c.kind === "record" || c.kind === "payment";

/** Criteria that affect matching and scoring. */
export const isActive = (c: Criterion) => !c.declined && c.check.kind !== "other";

export const RUSH_HOUR_FACTOR = 1.35;

/** How a commute is measured, in words; `to` is the destination as the geocoder found it. */
export function commuteMethod(c: CheckOf<"commute">, to?: string): string {
  return `${c.mode === "drive" ? "Drive" : c.mode === "bike" ? "Bike" : "Walk"} time${to ? ` to ${to}` : ""} from OpenStreetMap routing (OSRM)` +
    (c.mode === "drive" && c.rushHour ? `; free-flow × ${RUSH_HOUR_FACTOR} as a rush-hour estimate, not live traffic` : c.mode === "drive" ? ", free-flow (no traffic)" : "");
}

/** How a near check is measured, in words; `counting` is the mapped names a chain's name was read as. */
export function nearMethod(c: CheckOf<"near">, counting?: string[]): string {
  const label = PLACE_CATEGORIES[c.place].label;
  if (!c.name) return `Nearest mapped ${label}, straight-line (OpenStreetMap)`;
  return `Nearest mapped ${label} named "${c.name}"${counting?.length ? `, counting ${counting.join("; ")}` : ""}, straight-line (OpenStreetMap)`;
}

/** How a monthly payment is figured, and what it leaves out. */
export function paymentMethod(c: CheckOf<"payment">): string {
  const assumed = c.ratePercent == null ? " The rate is an assumption: give yours for a closer figure." : "";
  return `Estimated monthly payment: principal and interest (${termsText(c)}), plus the HOA fee from the listing and the latest property tax bill from public records, looked up for the homes shown. Not included: homeowner's insurance and mortgage insurance. An estimate, not a loan quote.${assumed}`;
}

function methodFor(c: CheckSpec): { method?: string; note?: string } {
  switch (c.kind) {
    case "field": return { method: "From the listing" };
    case "record": return { method: "Public property records (RentCast), looked up for the homes shown" };
    case "payment": return { method: paymentMethod(c) };
    case "commute":
      if (c.mode === "transit") return { note: "Transit times aren't available, so this can't be checked; a rail station nearby is the closest stand-in" };
      return { method: commuteMethod(c) };
    case "near": return { method: nearMethod(c) };
    case "distance": return { method: `Straight-line distance to ${c.to} (geocoded with OpenStreetMap)` };
    case "flood": return { method: "FEMA National Flood Hazard Layer" };
    case "busyRoad": return { method: "Distance to highways and major roads (Census TIGER); a proxy, not a noise measurement" };
    case "schoolDistrict": return { method: "Census Bureau school district boundaries: which district serves the address, not a school's attendance zone or a rating" };
    case "other": return {};
  }
}

const TIER_BY_KIND: Partial<Record<CheckSpec["kind"], Criterion["tier"]>> = {
  field: "listed", record: "listed", payment: "computed", commute: "computed", distance: "computed", flood: "computed", schoolDistrict: "computed",
};
/** Measurements that can also stand in for something judged: busy roads for "quiet", a rail station for "good transit". */
const STAND_INS = new Set<CheckSpec["kind"]>(["busyRoad", "near"]);

/** The free text a check carries besides its label, which the fair-housing screen reads too. */
const ownWords = (c: CheckSpec) => (c.kind === "other" ? c.description : c.kind === "near" ? c.name : undefined);

export function normalizeLedger(input: CriterionInput[]): Criterion[] {
  const seen = new Set<string>();
  return input.map((c, i) => {
    let id = (c.id ?? slug(c.label)) || `c${i}`;
    while (seen.has(id)) id = `${id}-${i}`;
    seen.add(id);
    const crit: Criterion = { ...c, id, mode: c.mode ?? "preference", weight: c.weight ?? 2 };

    const declined = screenCriterion(c.label, ownWords(c.check));
    if (declined) return decline(crit, declined);

    crit.tier = TIER_BY_KIND[c.check.kind] ?? (STAND_INS.has(c.check.kind) ? (c.tier === "judged" ? "judged" : "computed") : c.tier);
    Object.assign(crit, methodFor(c.check));
    if (c.check.kind === "busyRoad" && crit.tier === "judged") crit.proxy ??= "Distance from busy roads";
    if (c.check.kind === "near" && crit.tier === "judged") crit.proxy ??= `${c.check.name ?? `A ${PLACE_CATEGORIES[c.check.place].label}`} within ${c.check.withinMiles} mi`;
    if (c.check.kind === "other") {
      crit.note = c.tier === "judged"
        ? "Can't verify from data; shown so you know we heard it"
        : "No data source for this yet; shown so you know we heard it";
    }
    return crit;
  });
}

/** Kept visible as asked, never applied. */
function decline(c: Criterion, why: Declined, method?: string): Criterion {
  const { proxy: _, method: __, ...rest } = c;
  return { ...rest, tier: "judged", mode: "preference", check: { kind: "other" }, declined: true, note: `${why.reason}. ${why.suggestion}`, ...(method ? { method } : {}) };
}

/** What the fair-housing second opinion reads for each criterion the rules let through, by criterion id. */
export function secondOpinionTexts(ledger: Criterion[]): Map<string, string> {
  return new Map(ledger.filter((c) => !c.declined).map((c) => [c.id, criterionText(c.label, ownWords(c.check))]));
}

/**
 * Declines the criteria the second opinion says are about who lives in an area, with probability
 * `yes` at or above `declineAt`. It only adds declines: a criterion it has no answer for, or one
 * already declined, is left as it is.
 */
export function applySecondOpinion(ledger: Criterion[], yes: Map<string, number>, declineAt: number, model: string): Criterion[] {
  return ledger.map((c) => {
    const p = yes.get(c.id);
    return !c.declined && p !== undefined && p >= declineAt ? decline(c, SECOND_OPINION_DECLINED, `Fair-housing second opinion (${model})`) : c;
  });
}

function slug(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32);
}
