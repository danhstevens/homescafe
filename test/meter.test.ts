import { afterEach, expect, spyOn, test } from "bun:test";
import { config } from "../src/config.ts";
import { rentcastFetch, rentcastUsage, setRentcastUsed } from "../src/data/quota.ts";
import { sanitize } from "../src/data/records.ts";

const saved = { key: config.rentcastKey, cacheOnly: config.cacheOnly, cap: config.rentcastMonthlyCap, fetch: globalThis.fetch };
afterEach(() => {
  Object.assign(config, { rentcastKey: saved.key, cacheOnly: saved.cacheOnly, rentcastMonthlyCap: saved.cap });
  globalThis.fetch = saved.fetch;
});

function fakeRentcast() {
  config.rentcastKey = "test-key";
  config.cacheOnly = false;
  config.rentcastMonthlyCap = 1000;
  const calls: string[] = [];
  globalThis.fetch = (async (url: string) => { calls.push(url); return new Response("[]"); }) as unknown as typeof fetch;
  return calls;
}

test("the meter counts every RentCast call and warns at 50%", async () => {
  const calls = fakeRentcast();
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  spyOn(console, "log").mockImplementation(() => {});
  setRentcastUsed(499);
  await rentcastFetch("/listings/sale?city=Denver");
  expect(calls).toEqual(["https://api.rentcast.io/v1/listings/sale?city=Denver"]);
  expect(rentcastUsage().used).toBe(500);
  expect(warn.mock.calls.flat().join(" ")).toContain("500/1000 used this period (50%)");
  warn.mockRestore();
});

test("the meter never blocks a call, even over the allowance", async () => {
  const calls = fakeRentcast();
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  spyOn(console, "log").mockImplementation(() => {});
  setRentcastUsed(1000);
  const res = await rentcastFetch("/properties/x");
  expect(res.ok).toBe(true);
  expect(calls.length).toBe(1);
  expect(warn.mock.calls.flat().join(" ")).toContain("over the monthly allowance");
  warn.mockRestore();
});

test("property records never keep owner details", () => {
  const rec = sanitize({
    id: "1-Main-St", formattedAddress: "1 Main St", bedrooms: 3, features: { garage: true },
    owner: { names: ["Jane Doe"], mailingAddress: { formattedAddress: "PO Box 1" } }, ownerOccupied: true,
    legalDescription: "LOT 4 BLK 2", assessorID: "0123", history: { "2017-05-02": { price: 410000 } },
  });
  expect(rec).toEqual({ id: "1-Main-St", formattedAddress: "1 Main St", bedrooms: 3, features: { garage: true } } as never);
  expect(JSON.stringify(rec)).not.toContain("Jane");
});
