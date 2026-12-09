import { expect, test } from "bun:test";
import { evaluate, rank } from "../src/engine/evaluate.ts";
import { normalizeLedger } from "../src/engine/ledger.ts";
import { recordToHome } from "../src/data/properties.ts";
import type { PropertyRecord } from "../src/data/records.ts";

const ledger = normalizeLedger([
  { label: "Under $750K", tier: "listed", mode: "filter", check: { kind: "field", field: "price", op: "<=", value: 750000 } },
  { label: "Pool", tier: "listed", mode: "filter", check: { kind: "record", feature: "pool" } },
]);
const rec = (id: string, pool?: boolean): PropertyRecord => ({
  id, formattedAddress: `${id} St, Phoenix, AZ 85018`, latitude: 33.5, longitude: -112,
  bedrooms: 3, lastSalePrice: 410000, lastSaleDate: "2017-05-02T00:00:00.000Z", features: pool == null ? undefined : { pool },
});

test("an unlisted home's price is unknown until estimated, never its last sale price", () => {
  const home = recordToHome(rec("a", true));
  const [row] = evaluate([home], ledger, "buy", { records: new Map([["a", rec("a", true)]]) });
  const price = row!.receipts[0]!;
  expect(price.status).toBe("unknown");
  expect(price.evidence).toContain("last sold for $410K in 2017");
  expect(row!.misses).toEqual([]);
  expect(row!.unverified).toEqual(["under-750k"]);

  home.estimate = { value: 802000, low: 760000, high: 850000 };
  const [again] = evaluate([home], ledger, "buy", { records: new Map([["a", rec("a", true)]]) });
  expect(again!.receipts[0]!.status).toBe("missed");
  expect(again!.receipts[0]!.evidence).toStartWith("Est. $802K (automated value estimate");
});

test("homes confirmed on every must-have rank above ones with an unknown", () => {
  const listed = { ...recordToHome(rec("b")), offMarket: undefined, price: 700000 };
  const confirmed = { ...recordToHome(rec("c")), offMarket: undefined, price: 720000 };
  const records = new Map([["b", rec("b")], ["c", rec("c", true)]]);
  const order = rank(evaluate([listed, confirmed], ledger, "buy", { records })).map((e) => e.listing.id);
  expect(order).toEqual(["c", "b"]);
});

test("a detailed record without a pool means no pool; a missing lookup means not checked yet", () => {
  // RentCast records list a pool when there is one and never say "no pool".
  const detailed: PropertyRecord = { ...rec("d"), features: { floorCount: 1, garage: true } };
  const home = { ...recordToHome(detailed), offMarket: undefined, price: 700000 };
  const [noPool] = evaluate([home], ledger, "buy", { records: new Map([["d", detailed]]) });
  expect(noPool!.receipts[1]!.status).toBe("missed");
  expect(noPool!.receipts[1]!.evidence).toBe("No pool on the property record (records list one when there is)");

  const [notLooked] = evaluate([home], ledger, "buy", { records: new Map() });
  expect(notLooked!.receipts[1]!.unchecked).toBe(true);
  expect(notLooked!.unchecked).toEqual(["pool"]);

  const [bare] = evaluate([home], ledger, "buy", { records: new Map([["d", rec("d")]]) });
  expect(bare!.receipts[1]!.status).toBe("unknown"); // a record with no feature details proves nothing
  expect(bare!.unchecked).toEqual([]);
});
