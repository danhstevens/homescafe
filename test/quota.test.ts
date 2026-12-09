import { test, expect } from "bun:test";
import { config } from "../src/config.ts";
import { currentPeriod } from "../src/data/quota.ts";

test("billing period starts on the cycle day", () => {
  const day = config.rentcastCycleDay;
  config.rentcastCycleDay = 8;
  expect(currentPeriod(new Date("2026-12-09T00:00:00Z"))).toBe("2026-12-08");
  expect(currentPeriod(new Date("2026-12-07T23:59:00Z"))).toBe("2026-11-08");
  expect(currentPeriod(new Date("2027-01-03T00:00:00Z"))).toBe("2026-12-08");
  config.rentcastCycleDay = day;
});
