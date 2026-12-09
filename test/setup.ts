// Preloaded by bunfig.toml. Tests never touch the real cache, the RentCast meter or the
// network: Bun loads .env (with the real API key) before this runs, so override it here,
// before any test imports src/config.ts.
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.CACHE_PATH = join(tmpdir(), "homescafe-test.sqlite");
rmSync(process.env.CACHE_PATH, { force: true }); // fresh each run, so nothing cached leaks between runs
process.env.PLACES_PATH = join(tmpdir(), "homescafe-test-no-places.sqlite");
process.env.RENTCAST_API_KEY = "";
process.env.TYPESAFE_API_KEY = "";
process.env.CACHE_ONLY = "1";
process.env.MORTGAGE_RATE_PERCENT = "6.5"; // receipts quote the assumed rate

globalThis.fetch = (async (input: unknown) => {
  throw new Error(`Unexpected network call in a test: ${String(input)}`);
}) as unknown as typeof fetch;
