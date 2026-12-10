import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeRings, distanceToItem, encodeRings, nameMatches } from "../src/data/places.ts";
import { distanceToBBox, simplifyRing } from "../src/geo.ts";

// Around Denver. 0.001° of longitude ≈ 85 m here, 0.001° of latitude ≈ 111 m.
const LAT = 39.74, LNG = -104.95;
const at = (dx: number, dy: number): [number, number] => [LNG + dx, LAT + dy];
const pt = (dx: number, dy: number) => ({ lat: LAT + dy, lng: LNG + dx });

// An L-shaped park: a 0.004° square with its top-right quarter missing.
const L = [at(0, 0), at(0.004, 0), at(0.004, 0.002), at(0.002, 0.002), at(0.002, 0.004), at(0, 0.004), at(0, 0)];
const box = { minLat: LAT, maxLat: LAT + 0.004, minLng: LNG, maxLng: LNG + 0.004 };
// A square park with a private parcel (hole) in the middle.
const holed = [
  [at(0.01, 0), at(0.014, 0), at(0.014, 0.004), at(0.01, 0.004), at(0.01, 0)],
  [at(0.011, 0.001), at(0.013, 0.001), at(0.013, 0.003), at(0.011, 0.003), at(0.011, 0.001)],
];

test("a home in the notch of an L-shaped park is measured to the park's edge, not its box", () => {
  const home = pt(0.003, 0.003);
  expect(distanceToBBox(home, box)).toBe(0);
  const d = distanceToItem(home, { name: "L Park", bbox: box, rings: [L] });
  expect(d).toBeGreaterThan(80);
  expect(d).toBeLessThan(90);
  expect(distanceToItem(pt(0.001, 0.001), { name: "L Park", bbox: box, rings: [L] })).toBe(0);
  expect(distanceToItem(home, { name: "Point", bbox: box })).toBe(0); // no outline: box as before
});

test("a home on a private parcel inside a park is outside it", () => {
  const bbox = { minLat: LAT, maxLat: LAT + 0.004, minLng: LNG + 0.01, maxLng: LNG + 0.014 };
  const d = distanceToItem(pt(0.012, 0.002), { name: "Holed", bbox, rings: holed });
  expect(d).toBeGreaterThan(80); // 0.001° to the hole's sides
  expect(d).toBeLessThan(90);
  expect(distanceToItem(pt(0.0105, 0.002), { name: "Holed", bbox, rings: holed })).toBe(0);
});

test("outlines survive Float32 packing to within a meter and simplify without moving corners", () => {
  const back = decodeRings(encodeRings(holed));
  expect(back.length).toBe(2);
  back.flat().forEach(([lng, lat], i) => {
    const [lng0, lat0] = holed.flat()[i]!;
    expect(Math.abs(lng - lng0) * 85_000).toBeLessThan(1);
    expect(Math.abs(lat - lat0) * 111_000).toBeLessThan(1);
  });
  // A wiggly edge (2 m bumps) collapses at 5 m tolerance; the L's corners all stay.
  const wiggly: [number, number][] = [at(0, 0), ...Array.from({ length: 20 }, (_, i) => at(0.0002 * i, i % 2 ? 0.00002 : 0)), ...L.slice(1)];
  const s = simplifyRing(wiggly, 5);
  expect(s.length).toBeLessThan(wiggly.length - 10);
  for (const c of L) expect(s).toContainEqual(c);
});

test("the loader stores outlines for parks and the local extract measures to them", async () => {
  const dir = tmpdir();
  const src = join(dir, "homescafe-places-test.geojsonseq");
  const out = join(dir, "homescafe-places-test.sqlite");
  const feature = (geometry: unknown, properties: Record<string, string>) => "\x1e" + JSON.stringify({ type: "Feature", geometry, properties });
  await Bun.write(src, [
    feature({ type: "Polygon", coordinates: [L] }, { leisure: "park", name: "L Park" }),
    feature({ type: "Polygon", coordinates: holed }, { leisure: "park", name: "Holed Park" }),
    feature({ type: "Point", coordinates: at(0.006, 0.003) }, { shop: "supermarket", name: "Corner Market" }),
    // Far corners, so the extract's coverage contains the search area and nothing falls back to Overpass.
    feature({ type: "Point", coordinates: at(-0.5, -0.5) }, { highway: "trailhead" }),
    feature({ type: "Point", coordinates: at(0.5, 0.5) }, { highway: "trailhead" }),
    // A 20 m pocket park keeps only its box.
    feature({ type: "Polygon", coordinates: [[at(0.02, 0), at(0.0002 + 0.02, 0), at(0.0202, 0.0002), at(0.02, 0.0002), at(0.02, 0)]] }, { leisure: "park", name: "Pocket" }),
  ].join("\n") + "\n");
  const load = Bun.spawnSync(["bun", "scripts/load-places.ts", src, out]);
  expect(load.exitCode).toBe(0);
  expect(load.stdout.toString()).toContain("6 places, 2 with outlines");

  const db = new Database(out, { readonly: true });
  expect(db.query("SELECT count(*) n FROM places_shape").get()).toEqual({ n: 2 });
  db.close();

  // nearestPlaces opens the extract once per process, so ask a fresh one.
  const script = `
    import { nearestPlaces } from "./src/data/places.ts";
    const homes = [${JSON.stringify(pt(0.003, 0.003))}, ${JSON.stringify(pt(0.012, 0.002))}];
    console.log(JSON.stringify({ park: await nearestPlaces(homes, "park", 3000), grocery: await nearestPlaces(homes, "grocery", 3000) }));`;
  const run = Bun.spawnSync(["bun", "-e", script], {
    env: { ...process.env, PLACES_PATH: out, CACHE_PATH: join(dir, "homescafe-places-test-cache.sqlite") },
  });
  expect(run.exitCode).toBe(0);
  const res = JSON.parse(run.stdout.toString().trim().split("\n").pop()!);
  expect(res.park[0].name).toBe("L Park");
  expect(res.park[0].meters).toBeGreaterThan(80);
  expect(res.park[1].name).toBe("Holed Park");
  expect(res.park[1].meters).toBeGreaterThan(80);
  expect(res.grocery[0].name).toBe("Corner Market");
});

/** [the name the user said, the name on the map, whether it's that chain] */
const NAMES: [said: string, mapped: string, same: boolean][] = [
  ["Trader Joe's", "Trader Joe's", true],
  ["trader joes", "Trader Joe’s", true],
  ["Whole Foods", "Whole Foods Market", true],
  ["Walmart", "Walmart Neighborhood Market", true],
  ["Sprouts", "Sprouts Farmers Market", true],
  ["HEB", "H-E-B Grocery", true],
  ["King Soopers", "KingSoopers", true],
  ["Peets", "Peet's Coffee & Tea", true],
  ["Cafe Rio", "Café Rio", true],
  ["Whole Foods Market", "Whole Foods", false], // the user's words must all be there
  ["Target", "Targeted Fitness", false],
  ["Aldi", "Geraldine's Market", false],
  ["Safeway", "King Soopers", false],
  ["Trader Joe's", "", false], // mapped without a name
];
for (const [said, mapped, same] of NAMES) {
  test(`"${said}" ${same ? "is" : "isn't"} "${mapped || "(unnamed)"}"`, () => expect(nameMatches(said, mapped)).toBe(same));
}

test("a chain with no branch near the homes is looked for across the metro before anything is said", async () => {
  const dir = tmpdir();
  const src = join(dir, "homescafe-chain-test.geojsonseq");
  const out = join(dir, "homescafe-chain-test.sqlite");
  const feature = (coordinates: [number, number], properties: Record<string, string>) => "\x1e" + JSON.stringify({ type: "Feature", geometry: { type: "Point", coordinates }, properties });
  await Bun.write(src, [
    feature(at(0.001, 0), { shop: "supermarket", name: "King Soopers" }),
    feature(at(0.14, 0), { shop: "supermarket", name: "Trader Joe's" }), // about 7.4 mi east
    feature(at(-0.9, -0.9), { highway: "trailhead" }), // far corners: the extract covers the wide search
    feature(at(0.9, 0.9), { highway: "trailhead" }),
  ].join("\n") + "\n");
  expect(Bun.spawnSync(["bun", "scripts/load-places.ts", src, out]).exitCode).toBe(0);

  const script = `
    import { enrich } from "./src/engine/enrich.ts";
    import { normalizeLedger } from "./src/engine/ledger.ts";
    const homes = [{ id: "home", formattedAddress: "home", latitude: ${LAT}, longitude: ${LNG} }];
    const out = {};
    for (const name of ["Trader Joe's", "Costco"]) {
      const ledger = normalizeLedger([{ label: "It", tier: "computed", mode: "filter", check: { kind: "near", place: "grocery", withinMiles: 1, name } }]);
      const en = await enrich(homes, ledger, undefined, 5000);
      out[name] = { receipt: en.computed.get("it").get("home"), method: en.methods.get("it") };
    }
    console.log(JSON.stringify(out));
    process.exit(0); // enrich's time budget is still counting down`;
  const run = Bun.spawnSync(["bun", "-e", script], {
    env: { ...process.env, PLACES_PATH: out, CACHE_PATH: join(dir, "homescafe-chain-test-cache.sqlite") },
  });
  expect(run.exitCode).toBe(0);
  const res = JSON.parse(run.stdout.toString().trim().split("\n").pop()!);
  // Nothing within the usual 2.5 mi, but there is one across town: a miss, with how far.
  expect(res["Trader Joe's"].receipt).toMatchObject({ status: "missed", evidence: "Trader Joe's, 7.4 mi east, straight line (OpenStreetMap)" });
  expect(res["Trader Joe's"].method).toBe('Nearest mapped grocery store named "Trader Joe\'s", counting Trader Joe\'s, straight-line (OpenStreetMap)');
  // Nothing by that name within 25 mi: unknown.
  expect(res.Costco.receipt).toMatchObject({ status: "unknown", evidence: 'No grocery store named "Costco" is mapped within 25 mi of these homes (OpenStreetMap), so this can\'t be checked' });
});
