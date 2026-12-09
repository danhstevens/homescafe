import { Database } from "bun:sqlite";
import { config } from "../config.ts";
import { RentCastError } from "./rentcast-error.ts";

/**
 * Meter on RentCast requests: every call goes through rentcastFetch and is
 * counted against the plan's monthly allowance. It only counts and warns; it
 * never blocks a call. Usage shows in /health and `bun scripts/quota.ts`.
 * The count lives in the cache database and survives restarts and deploys.
 */
const db = new Database(config.cachePath, { create: true });
db.exec(`CREATE TABLE IF NOT EXISTS api_usage (
  period TEXT NOT NULL,
  source TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (period, source)
)`);
const getN = db.query<{ n: number }, [string, string]>("SELECT n FROM api_usage WHERE period = ? AND source = ?");
const bump = db.query("INSERT INTO api_usage (period, source, n) VALUES (?, ?, 1) ON CONFLICT (period, source) DO UPDATE SET n = n + 1");
const setN = db.query("INSERT OR REPLACE INTO api_usage (period, source, n) VALUES (?, ?, ?)");

/** Billing period label, e.g. "2026-12-08", the day the current cycle started. */
export function currentPeriod(now = new Date()): string {
  const day = config.rentcastCycleDay;
  let y = now.getUTCFullYear();
  let m = now.getUTCMonth();
  if (now.getUTCDate() < day) m -= 1;
  if (m < 0) { m = 11; y -= 1; }
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return `${y}-${String(m + 1).padStart(2, "0")}-${String(Math.min(day, last)).padStart(2, "0")}`;
}

export function rentcastUsage() {
  const period = currentPeriod();
  const used = getN.get(period, "rentcast")?.n ?? 0;
  return { period, used, cap: config.rentcastMonthlyCap, remaining: Math.max(0, config.rentcastMonthlyCap - used) };
}

export function setRentcastUsed(n: number) {
  setN.run(currentPeriod(), "rentcast", n);
}

const WARN_AT = [0.5, 0.75, 0.9];

/** The only way this server talks to RentCast. */
export async function rentcastFetch(path: string, opts: { timeoutMs?: number } = {}): Promise<Response> {
  if (!config.rentcastKey) throw new RentCastError("RENTCAST_API_KEY is not set on the server");
  if (config.cacheOnly) throw new RentCastError("Server is in cache-only mode and this search is not cached");
  const { period, used, cap } = rentcastUsage();
  bump.run(period, "rentcast");
  const n = used + 1;
  for (const w of WARN_AT) if (n === Math.ceil(cap * w)) console.warn(`rentcast budget: ${n}/${cap} used this period (${Math.round(w * 100)}%)`);
  if (n > cap) console.warn(`rentcast budget: ${n}/${cap}, over the monthly allowance (overage)`);
  console.log(`rentcast ${n}/${cap} GET ${path.split("?")[0]}`);
  return fetch(`https://api.rentcast.io/v1${path}`, {
    headers: { "X-Api-Key": config.rentcastKey, Accept: "application/json" },
    signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
  });
}
