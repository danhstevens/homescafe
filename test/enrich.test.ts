import { expect, mock, spyOn, test } from "bun:test";
import type { LatLng } from "../src/geo.ts";
import { normalizeLedger } from "../src/engine/ledger.ts";
import type { Listing } from "../src/data/rentcast.ts";

// A router that answers for the first two homes it's given, then stalls until released.
const asked: LatLng[][] = [];
let release = () => {};
// Mocks outlive this file, so the rest of the module stays real for the tests that run after it.
const realGeocode = { ...(await import("../src/data/geocode.ts")) };
mock.module("../src/data/geocode.ts", () => ({
  ...realGeocode,
  geocode: async () => ({ lat: 39.7527, lng: -105.0001, label: "Union Station" }),
}));
mock.module("../src/data/routing.ts", () => ({
  travelMinutes: async (origins: LatLng[], _dest: LatLng, _mode: string, onResult?: (i: number, m: number | null) => void) => {
    asked.push(origins);
    onResult?.(0, 8);
    onResult?.(1, 12);
    await new Promise<void>((r) => { release = r; });
    origins.slice(2).forEach((_, j) => onResult?.(j + 2, 25));
    return origins.map((_, i) => (i === 0 ? 8 : i === 1 ? 12 : 25));
  },
}));
const { enrich } = await import("../src/engine/enrich.ts");

const ledger = normalizeLedger([
  { label: "Under 30 min to downtown", tier: "computed", mode: "filter", check: { kind: "commute", to: "Union Station, Denver, CO", maxMinutes: 30, mode: "drive", rushHour: false } },
]);
const ID = "under-30-min-to-downtown";
// Due north of Union Station: about 1, 2, 3 and 4 km, plus one 150 km away. Listed out of order.
const at = (id: string, km: number): Listing => ({ id, formattedAddress: id, latitude: 39.7527 + km / 111.2, longitude: -105.0001 });
const homes = [at("km3", 3), at("far", 150), at("km1", 1), at("km4", 4), at("km2", 2)];

test("slow routing returns the closest homes first and says the rest are still coming", async () => {
  spyOn(console, "log").mockImplementation(() => {});
  const en = await enrich(homes, ledger, undefined, 50);
  const got = en.computed.get(ID)!;

  // Provably too far for a 30 (+10 relaxation) minute drive: settled without asking the router.
  expect(got.get("far")!.status).toBe("missed");
  expect(got.get("far")!.evidence).toStartWith("At least");
  expect(asked[0]!.length).toBe(4);

  // Routed closest first, so the two answers that came back are for the two nearest homes.
  expect(got.get("km1")!.value).toBe(8);
  expect(got.get("km2")!.value).toBe(12);
  expect(got.has("km3")).toBe(false);
  expect(en.pending.get(ID)).toBe("Still checking routing: 3 of 5 homes done; ask again in a minute for the rest");

  // Results that land after we've answered don't change the answer already given.
  release();
  await Bun.sleep(10);
  expect(en.computed.get(ID)!.size).toBe(3);
});
