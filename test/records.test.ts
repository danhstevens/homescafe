// Criteria checked against a home's public record: what the county wrote down, in the county's words.
import { expect, test } from "bun:test";
import type { PropertyRecord } from "../src/data/records.ts";
import { evaluate, type Receipt } from "../src/engine/evaluate.ts";
import { CriterionInput, normalizeLedger, type CheckOf } from "../src/engine/ledger.ts";
import { gapText, relaxations } from "../src/engine/relax.ts";
import type { Listing } from "../src/data/rentcast.ts";

type Features = NonNullable<PropertyRecord["features"]>;
type RecordCheck = Omit<CheckOf<"record">, "kind">;

const HOME: Listing = { id: "1-Test-St", formattedAddress: "1 Test St", latitude: 39.7, longitude: -105, bedrooms: 3, price: 500_000 };

/** The receipt for one record criterion against one home's record (null = no record exists). */
function receipt(check: RecordCheck, record: Partial<PropertyRecord> | null): Receipt {
  const ledger = normalizeLedger([{ label: "It", tier: "listed", mode: "filter", check: { kind: "record", ...check } }]);
  const records = new Map([[HOME.id, record && { id: HOME.id, ...record }]]);
  return evaluate([HOME], ledger, "buy", { records })[0]!.receipts[0]!;
}
const withFeatures = (features: Features) => ({ features });

/** [what the user asked, the check, the record's features, status, evidence] */
const DESCRIBED: [what: string, check: RecordCheck, features: Features, status: Receipt["status"], evidence: string][] = [
  ["a ranch", { feature: "style", is: ["Ranch", "Rambler"] }, { architectureType: "Ranch" }, "met", "Style: Ranch (property record)"],
  ["a ranch, recorded as a rambler", { feature: "style", is: ["Ranch", "Rambler"] }, { architectureType: "Rambler" }, "met", "Style: Rambler (property record)"],
  ["a ranch, but it's a split level", { feature: "style", is: ["Ranch", "Rambler"] }, { architectureType: "Split Level" }, "missed", "Style: Split Level (property record)"],
  ["brick, recorded with a second material", { feature: "exterior", is: ["Brick"] }, { exteriorType: "Frame / Brick Veneer" }, "met", "Exterior: Frame / Brick Veneer (property record)"],
  ["brick, but it's wood", { feature: "exterior", is: ["Brick"] }, { exteriorType: "Wood" }, "missed", "Exterior: Wood (property record)"],
  ["a mountain view", { feature: "view", is: ["Mountain"] }, { viewType: "Mountain" }, "met", "View: Mountain (property record)"],
  ["on the water", { feature: "view", is: ["Water", "Waterfront", "Lake", "Ocean"] }, { viewType: "Lake" }, "met", "View: Lake (property record)"],
  // "Water" is not "Waterfront": values match as whole words, so each one that counts is listed.
  ["a water view, but the record says waterfront", { feature: "view", is: ["Water"] }, { viewType: "Waterfront" }, "missed", "View: Waterfront (property record)"],
  ["not on a major street", { feature: "view", is: ["Major Street", "High Traffic Area", "Freeway", "Thoroughfare"], has: false }, { viewType: "Major Street" }, "missed", "View: Major Street (property record)"],
  ["not on a major street, and it's a cul-de-sac", { feature: "view", is: ["Major Street", "High Traffic Area"], has: false }, { viewType: "Cul-de-sac" }, "met", "View: Cul-de-sac (property record)"],
  ["a metal roof", { feature: "roof", is: ["Metal"] }, { roofType: "Asphalt Shingle" }, "missed", "Roof: Asphalt Shingle (property record)"],
  ["forced air, recorded more exactly", { feature: "heating", is: ["Forced Air"] }, { heating: true, heatingType: "Forced Air Gas" }, "met", "Heating: Forced Air Gas (property record)"],
  ["a swamp cooler", { feature: "cooling", is: ["Evaporative"] }, { cooling: true, coolingType: "Central" }, "missed", "Cooling: Central (property record)"],
  ["an attached garage", { feature: "garageType", is: ["Attached", "Built-in"] }, { garage: true, garageType: "Attached" }, "met", "Garage: Attached (property record)"],
  ["an attached garage, but it's detached", { feature: "garageType", is: ["Attached", "Built-in"] }, { garage: true, garageType: "Detached" }, "missed", "Garage: Detached (property record)"],
  ["an in-ground pool", { feature: "poolType", is: ["In-Ground"] }, { pool: true, poolType: "In-Ground Pool" }, "met", "Pool: In-Ground Pool (property record)"],
  ["a slab foundation", { feature: "foundation", is: ["Slab"] }, { foundationType: "Slab / Mat / Raft" }, "met", "Foundation: Slab / Mat / Raft (property record)"],
];

for (const [what, check, features, status, evidence] of DESCRIBED) {
  test(`${what}: ${status}, quoting the record`, () => {
    expect(receipt(check, withFeatures(features))).toMatchObject({ status, evidence });
  });
}

/** Yes/no and counted features: [what the user asked, the check, the record's features, status, evidence] */
const COUNTED: [what: string, check: RecordCheck, features: Features, status: Receipt["status"], evidence: string][] = [
  ["a garage", { feature: "garage" }, { garage: true, garageSpaces: 2, garageType: "Attached" }, "met", "2-car attached garage (property record)"],
  ["a garage, with no count on record", { feature: "garage" }, { garage: true, garageType: "Carport" }, "met", "Garage: carport (property record)"],
  ["a garage, known only by its spaces", { feature: "garage" }, { garageSpaces: 1 }, "met", "1-car garage (property record)"],
  ["a garage, and the record says none", { feature: "garage" }, { garage: false }, "missed", "No garage (property record)"],
  ["a garage, and a detailed record lists none", { feature: "garage" }, { pool: true }, "missed", "No garage on the property record (records list one when there is)"],
  ["no pool, and a detailed record lists none", { feature: "pool", has: false }, { garage: true }, "met", "No pool on the property record (records list one when there is)"],
  ["no pool, but there is one", { feature: "pool", has: false }, { pool: true, poolType: "In-Ground" }, "missed", "Pool: in-ground (property record)"],
  ["a fireplace", { feature: "fireplace" }, { fireplace: true, fireplaceType: "Gas Log" }, "met", "Fireplace: gas log (property record)"],
  ["central air", { feature: "centralAir" }, { cooling: true, coolingType: "Central" }, "met", "Cooling: Central (property record)"],
  ["central air, but it's a swamp cooler", { feature: "centralAir" }, { cooling: true, coolingType: "Evaporative" }, "missed", "Cooling: Evaporative (property record)"],
  ["central air, and the record says no cooling", { feature: "centralAir" }, { cooling: false }, "missed", "No cooling listed (property record)"],
  ["central air, with cooling of no stated type", { feature: "centralAir" }, { cooling: true }, "unknown", "Cooling: type not stated (property record)"],
  ["central air, and the record doesn't mention cooling", { feature: "centralAir" }, { garage: true }, "unknown", "Property record doesn't list cooling"],
  ["a 2-car garage", { feature: "garageSpaces", op: ">=", value: 2 }, { garageSpaces: 3 }, "met", "3-car garage (property record)"],
  ["a 2-car garage, but it's one", { feature: "garageSpaces", op: ">=", value: 2 }, { garageSpaces: 1 }, "missed", "1-car garage (property record)"],
  ["a 2-car garage, and there's no garage", { feature: "garageSpaces", op: ">=", value: 2 }, { garage: false }, "missed", "No garage (property record)"],
  ["a 2-car garage, with no count on record", { feature: "garageSpaces", op: ">=", value: 2 }, { garage: true }, "unknown", "Property record doesn't list garage spaces"],
  ["single-story", { feature: "stories", op: "<=", value: 1 }, { floorCount: 1 }, "met", "1 story (property record)"],
  ["single-story, but it has two", { feature: "stories", op: "<=", value: 1 }, { floorCount: 2 }, "missed", "2 stories (property record)"],
  ["single-story, with no count on record", { feature: "stories", op: "<=", value: 1 }, { garage: true }, "unknown", "Property record doesn't list stories"],
];
for (const [what, check, features, status, evidence] of COUNTED) {
  test(`${what}: ${status}`, () => {
    expect(receipt(check, withFeatures(features))).toMatchObject({ status, evidence });
  });
}

test("a record that doesn't describe the feature is unknown, not a miss: counties record different things", () => {
  const denver = withFeatures({ garage: true, garageType: "Attached", heating: true, heatingType: "Forced Air", exteriorType: "Brick" });
  expect(receipt({ feature: "view", is: ["Mountain"] }, denver)).toMatchObject({ status: "unknown", evidence: "Property record doesn't list a view" });
  expect(receipt({ feature: "style", is: ["Ranch"] }, denver)).toMatchObject({ status: "unknown", evidence: "Property record doesn't list an architectural style" });
  expect(receipt({ feature: "roof", is: ["Metal"] }, denver)).toMatchObject({ status: "unknown", evidence: "Property record doesn't list a roof type" });
  // Ruling something out needs the record to say what's there, too.
  expect(receipt({ feature: "view", is: ["Major Street"], has: false }, denver).status).toBe("unknown");
  expect(receipt({ feature: "cooling", is: ["Central"] }, denver)).toMatchObject({ status: "unknown", evidence: "Property record doesn't list a cooling type" });
});

test("a garage or pool with no type on record is unknown; no garage or pool at all is a miss", () => {
  expect(receipt({ feature: "garageType", is: ["Attached"] }, withFeatures({ garage: true, garageSpaces: 2 }))).toMatchObject({ status: "unknown", evidence: "Garage on the property record, type not stated" });
  expect(receipt({ feature: "garageType", is: ["Attached"] }, withFeatures({ fireplace: true }))).toMatchObject({ status: "missed", evidence: "No garage on the property record" });
  expect(receipt({ feature: "poolType", is: ["In-Ground"] }, withFeatures({ garage: true }))).toMatchObject({ status: "missed", evidence: "No pool on the property record" });
  expect(receipt({ feature: "cooling", is: ["Central"] }, withFeatures({ cooling: false }))).toMatchObject({ status: "missed", evidence: "No cooling on the property record" });
  // "Not a carport" is satisfied by having no garage of any kind.
  expect(receipt({ feature: "garageType", is: ["Carport"], has: false }, withFeatures({ fireplace: true })).status).toBe("met");
});

test("no record, or a record that hasn't been looked up, is unknown for every feature", () => {
  expect(receipt({ feature: "view", is: ["Mountain"] }, null)).toMatchObject({ status: "unknown", evidence: "No public property record found" });
  expect(receipt({ feature: "propertyTax", op: "<=", value: 5_000 }, null).status).toBe("unknown");
  expect(receipt({ feature: "style", is: ["Ranch"] }, { bedrooms: 3 })).toMatchObject({ status: "unknown", evidence: "Property record has no feature details" });

  const ledger = normalizeLedger([{ label: "Brick", tier: "listed", mode: "filter", check: { kind: "record", feature: "exterior", is: ["Brick"] } }]);
  const notLookedUp = evaluate([HOME], ledger, "buy", { records: new Map() })[0]!;
  expect(notLookedUp.receipts[0]).toMatchObject({ status: "unknown", unchecked: true });
  expect(notLookedUp.unverified).toEqual([ledger[0]!.id]);
});

const taxes = (...bills: [year: number, total?: number][]) => ({ propertyTaxes: Object.fromEntries(bills.map(([year, total]) => [String(year), { year, total }])) });

test("property tax is the latest year's bill on the record", () => {
  const record = taxes([2023, 3_800], [2025, 4_065.4], [2024, 3_950]);
  expect(receipt({ feature: "propertyTax", op: "<=", value: 5_000 }, record)).toMatchObject({ status: "met", evidence: "$4,065 property tax in 2025 (property record)", value: 4_065 });
  expect(receipt({ feature: "propertyTax", op: "<=", value: 4_000 }, record)).toMatchObject({ status: "missed", evidence: "$4,065 property tax in 2025 (property record)" });
  // Tax bills are on the record itself, so a record with no feature details still answers.
  expect(receipt({ feature: "propertyTax", value: 5_000 }, { ...record, features: undefined }).status).toBe("met");
});

test("a record with no tax bill, or a year with no amount, is unknown", () => {
  expect(receipt({ feature: "propertyTax", op: "<=", value: 5_000 }, withFeatures({ garage: true }))).toMatchObject({ status: "unknown", evidence: "Property record doesn't list property taxes" });
  // 2025 has no amount yet, so the latest bill is 2024's.
  expect(receipt({ feature: "propertyTax", op: "<=", value: 5_000 }, taxes([2025], [2024, 3_950])).evidence).toBe("$3,950 property tax in 2024 (property record)");
});

test("a home just over the tax limit is a near miss with the gap, and the limit can be raised to include it", () => {
  const ledger = normalizeLedger([{ label: "Property tax under $4,000", tier: "listed", mode: "filter", check: { kind: "record", feature: "propertyTax", op: "<=", value: 4_000 } }]);
  const rows = evaluate([HOME], ledger, "buy", { records: new Map([[HOME.id, { id: HOME.id, ...taxes([2025, 4_600]) }]]) });
  expect(gapText(ledger[0]!, rows[0]!.receipts[0], "buy")).toBe("$600/yr over");
  expect(relaxations(rows, ledger, "buy", new Set())).toEqual([{
    criterionId: ledger[0]!.id, label: "Property tax up to $5,000/yr", adds: 1,
    change: { check: { kind: "record", feature: "propertyTax", op: "<=", value: 5_000 }, label: "Property tax under $5,000" },
  }]);
});

test("a check the server couldn't run is rejected with what's missing, so the model can fix it", () => {
  const criterion = (check: object) => CriterionInput.safeParse({ label: "It", tier: "listed", check: { kind: "record", ...check } });
  expect(criterion({ feature: "view", is: ["Mountain"] }).success).toBe(true);
  expect(criterion({ feature: "garage" }).success).toBe(true);
  expect(criterion({ feature: "propertyTax", op: "<=", value: 5_000 }).success).toBe(true);

  const noValues = criterion({ feature: "view" });
  expect(noValues.success).toBe(false);
  expect(noValues.error!.issues[0]!.message).toContain('record feature "view" needs "is"');
  const noAmount = criterion({ feature: "propertyTax" });
  expect(noAmount.error!.issues[0]!.message).toContain('record feature "propertyTax" needs "value"');
  expect(criterion({ feature: "basement" }).success).toBe(false);
});
