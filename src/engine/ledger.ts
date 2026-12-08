import { z } from "zod";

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

const FieldCheck = z.object({
  kind: z.literal("field"),
  field: z.enum(LISTED_FIELDS),
  op: z.enum(["<=", ">=", "=", "in"]),
  value: z.union([z.number(), z.string().max(40), z.array(z.string().max(40)).max(10)]),
});

/** Placeholder for computed/judged criteria until their checks are implemented. */
const OtherCheck = z.object({
  kind: z.literal("other"),
  description: z.string().max(200).optional(),
});

export const CheckSpec = z.discriminatedUnion("kind", [FieldCheck, OtherCheck]);
export type CheckSpec = z.infer<typeof CheckSpec>;

export const CriterionInput = z.object({
  id: z.string().max(40).optional(),
  label: z.string().min(1).max(120).describe("User-facing wording, e.g. 'Under $750K' or 'Quiet street'"),
  tier: z.enum(["listed", "computed", "judged"]),
  mode: z.enum(["filter", "preference"]).default("preference")
    .describe("filter only if the user said must / at least / no more than / under; otherwise preference"),
  weight: z.number().min(1).max(5).optional().describe("Preferences only. 1-5, default 2"),
  check: CheckSpec,
  proxy: z.string().max(160).optional(),
});
export type CriterionInput = z.infer<typeof CriterionInput>;

export type Criterion = Omit<CriterionInput, "id" | "mode" | "weight"> & {
  id: string;
  mode: "filter" | "preference";
  weight: number;
  /** Set when the server cannot check this criterion (yet); shown in the ledger. */
  note?: string;
};

export function normalizeLedger(input: CriterionInput[]): Criterion[] {
  const seen = new Set<string>();
  return input.map((c, i) => {
    let id = (c.id ?? slug(c.label)) || `c${i}`;
    while (seen.has(id)) id = `${id}-${i}`;
    seen.add(id);
    const crit: Criterion = { ...c, id, mode: c.mode ?? "preference", weight: c.weight ?? 2 };
    if (c.check.kind === "field") crit.tier = "listed";
    if (c.check.kind === "other") {
      crit.note = c.tier === "judged"
        ? "Can't verify from data; shown so you know we heard it"
        : "Not checked yet: this data source isn't connected";
    }
    return crit;
  });
}

function slug(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32);
}
