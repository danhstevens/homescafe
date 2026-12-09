import { expect, test } from "bun:test";
import { buildComparison, compareHomes, compareText, type Home } from "../src/compare.ts";
import { normalizeLedger } from "../src/engine/ledger.ts";
import type { Listing } from "../src/data/rentcast.ts";

const ledger = normalizeLedger([
  { label: "Under 25 min to Union Station", tier: "computed", mode: "filter", check: { kind: "commute", to: "Union Station, Denver, CO", maxMinutes: 25, mode: "drive", rushHour: false } },
  { label: "Pool", tier: "listed", mode: "preference", check: { kind: "record", feature: "pool" } },
]);
const [COMMUTE, POOL] = ledger.map((c) => c.id) as [string, string];

const listing = (id: string, extra: Partial<Listing> = {}): Listing => ({
  id, formattedAddress: `${id} Main St, Denver, CO 80202`, addressLine1: `${id} Main St`, city: "Denver", state: "CO",
  latitude: 39.75, longitude: -105, bedrooms: 3, bathrooms: 2, squareFootage: 1_600, price: 600_000, propertyType: "Single Family", ...extra,
});
const home = (id: string, extra: Partial<Home> = {}, l: Partial<Listing> = {}): Home => ({
  id, listing: listing(id, l), record: { id, features: { garage: true } }, around: { places: new Map() },
  seen: {
    ledger, anchors: [], searchedAt: 0,
    receipts: [{ criterionId: COMMUTE, status: "met", evidence: "12 min drive" }, { criterionId: POOL, status: "missed", evidence: "No pool on the property record" }],
  },
  ...extra,
});
const row = (c: ReturnType<typeof buildComparison>, label: string) => c.sections.flatMap((s) => s.rows).find((r) => r.label === label);

test("highlights the lowest asking price and the most space, and marks rows that differ", () => {
  const c = buildComparison("buy", [home("A"), home("B", {}, { price: 550_000, squareFootage: 2_000 })]);
  expect(row(c, "Price")!.cells.map((x) => x.best ?? false)).toEqual([false, true]);
  expect(row(c, "Size")!.cells.map((x) => x.best ?? false)).toEqual([false, true]);
  expect(row(c, "Bedrooms")!.differs).toBe(false);
  expect(row(c, "Bedrooms")!.cells.some((x) => x.best)).toBe(false);
  expect(compareText(c)).toContain("- Bedrooms (same): A 3 | B 3");
});

test("an estimate for a home that isn't listed never wins on price", () => {
  const c = buildComparison("buy", [home("A"), home("B", {}, { offMarket: true, price: undefined, estimate: { value: 400_000 } })]);
  expect(row(c, "Price")!.cells.map((x) => x.text)).toEqual(["$600K", "Est. $400K (not listed)"]);
  expect(row(c, "Price")!.cells.some((x) => x.best)).toBe(false);
});

test("criteria rows reuse the receipts from the home's latest search", () => {
  const c = buildComparison("buy", [home("A"), home("B", { seen: undefined })]);
  const commute = row(c, "Under 25 min to Union Station")!;
  expect(commute.cells[0]).toEqual({ text: "12 min drive", status: "met" });
  expect(commute.cells[1]).toEqual({ text: "Not in a recent search", status: "unknown" });
  expect(row(c, "Pool (nice)")!.cells[0]!.status).toBe("missed");
});

test("when no home has a public record, there is no record section rather than a column of 'No record'", () => {
  const titles = (homes: Home[]) => buildComparison("buy", homes).sections.map((s) => s.title);
  expect(titles([home("A", { record: null }), home("B", { record: null })])).toEqual(["The basics", "Your criteria"]);
  expect(titles([home("A"), home("B", { record: null })])).toEqual(["The basics", "Your criteria", "Public record"]);
});

test("record features: absent means none on record, no record means unknown", () => {
  const c = buildComparison("buy", [home("A"), home("B", { record: null }), home("C", { record: { id: "C", features: { pool: true, poolType: "In-ground" } } })]);
  expect(row(c, "Pool")!.cells.map((x) => x.text)).toEqual(["None on record", "No record", "Yes (in-ground)"]);
});

test("no major road within a mile is the quietest, and rows nobody has data for are dropped", () => {
  const c = buildComparison("buy", [
    home("A", { around: { places: new Map(), road: { meters: 120, name: "Colfax Ave", kind: "primary" } } }),
    home("B", { around: { places: new Map(), road: null } }),
  ]);
  const road = row(c, "Major road")!;
  expect(road.cells.map((x) => x.text)).toEqual(["394 ft (Colfax Ave)", "None within a mile"]);
  expect(road.cells[1]!.best).toBe(true);
  expect(row(c, "Flood zone")).toBeUndefined();
  expect(row(c, "Lot")).toBeUndefined();
});

test("ids that aren't from a search come back as an error, not an empty table", async () => {
  const c = await compareHomes({ ids: ["nope-1", "nope-2"], intent: "buy" });
  expect(c.error).toContain("Couldn't find nope-1, nope-2");
  expect(c.homes).toEqual([]);
});

test("how the record describes each home is compared in the county's words; a row no record fills is left out", () => {
  const c = buildComparison("buy", [
    home("A", { record: { id: "A", features: { architectureType: "Ranch", exteriorType: "Brick" } } }),
    home("B", { record: { id: "B", features: { architectureType: "Split Level" } } }),
  ]);
  expect(row(c, "Style")!.cells.map((x) => x.text)).toEqual(["Ranch", "Split Level"]);
  expect(row(c, "Exterior")!.cells.map((x) => x.text)).toEqual(["Brick", "—"]);
  expect(row(c, "View")).toBeUndefined();
});
