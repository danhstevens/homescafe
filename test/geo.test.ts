import { expect, test } from "bun:test";
import { distanceToBBox, distanceToPath, haversine, inRings, tilesFor } from "../src/geo.ts";

test("haversine: Denver Union Station to the Capitol is about 2 km", () => {
  const d = haversine({ lat: 39.7532, lng: -105.0001 }, { lat: 39.7393, lng: -104.9848 });
  expect(d).toBeGreaterThan(1900);
  expect(d).toBeLessThan(2200);
});

test("point to path distance uses the nearest segment", () => {
  const path = [{ lat: 39.75, lng: -105.0 }, { lat: 39.75, lng: -104.99 }];
  const d = distanceToPath({ lat: 39.751, lng: -104.995 }, path);
  expect(d).toBeGreaterThan(100);
  expect(d).toBeLessThan(120); // 0.001° lat ≈ 111 m
});

test("even-odd polygon test handles holes", () => {
  const outer: [number, number][] = [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]];
  const hole: [number, number][] = [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]];
  expect(inRings({ lat: 2, lng: 2 }, [outer, hole])).toBe(true);
  expect(inRings({ lat: 5, lng: 5 }, [outer, hole])).toBe(false);
  expect(inRings({ lat: 11, lng: 5 }, [outer, hole])).toBe(false);
});

test("distance to a box is zero inside", () => {
  const b = { minLat: 39.7, maxLat: 39.8, minLng: -105.0, maxLng: -104.9 };
  expect(distanceToBBox({ lat: 39.75, lng: -104.95 }, b)).toBe(0);
  expect(distanceToBBox({ lat: 39.81, lng: -104.95 }, b)).toBeGreaterThan(1000);
});

test("tiles are stable grid cells", () => {
  const t = tilesFor({ minLat: 39.65, maxLat: 39.75, minLng: -105.05, maxLng: -104.95 }, 0.1);
  expect(t.map((x) => x.key)).toEqual(["0.1:-1051:396", "0.1:-1050:396", "0.1:-1051:397", "0.1:-1050:397"]);
});
