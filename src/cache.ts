import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { config } from "./config.ts";

/**
 * Tiny SQLite key/value cache with per-entry TTL.
 * Namespaces keep listings (short TTL) apart from enrichment (long TTL).
 */
mkdirSync(dirname(config.cachePath), { recursive: true });
const db = new Database(config.cachePath, { create: true });
db.exec("PRAGMA journal_mode = WAL;");
db.exec(`CREATE TABLE IF NOT EXISTS kv (
  ns TEXT NOT NULL,
  k TEXT NOT NULL,
  v TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (ns, k)
)`);
db.exec(`CREATE TABLE IF NOT EXISTS blobs (
  k TEXT PRIMARY KEY,
  content_type TEXT NOT NULL,
  data BLOB NOT NULL,
  expires_at INTEGER NOT NULL
)`);

const getStmt = db.query<{ v: string; expires_at: number; created_at: number }, [string, string]>(
  "SELECT v, expires_at, created_at FROM kv WHERE ns = ? AND k = ?",
);
const putStmt = db.query(
  "INSERT OR REPLACE INTO kv (ns, k, v, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
);

export const HOUR = 3600_000;
export const DAY = 24 * HOUR;

export function cacheGet<T>(ns: string, key: string, opts: { allowStale?: boolean } = {}): { value: T; stale: boolean; createdAt: number } | undefined {
  const row = getStmt.get(ns, key);
  if (!row) return undefined;
  const stale = row.expires_at < Date.now();
  if (stale && !opts.allowStale) return undefined;
  return { value: JSON.parse(row.v) as T, stale, createdAt: row.created_at };
}

export function cachePut<T>(ns: string, key: string, value: T, ttlMs: number): void {
  const now = Date.now();
  putStmt.run(ns, key, JSON.stringify(value), now + ttlMs, now);
}

/**
 * Read-through cache. On upstream failure, serves a stale entry if one exists,
 * so the demo keeps working when an API is down.
 */
export async function cached<T>(ns: string, key: string, ttlMs: number, fetcher: () => Promise<T>): Promise<T> {
  const hit = cacheGet<T>(ns, key);
  if (hit) return hit.value;
  try {
    const value = await fetcher();
    cachePut(ns, key, value, ttlMs);
    return value;
  } catch (err) {
    const stale = cacheGet<T>(ns, key, { allowStale: true });
    if (stale) return stale.value;
    throw err;
  }
}

const blobGet = db.query<{ content_type: string; data: Uint8Array; expires_at: number }, [string]>(
  "SELECT content_type, data, expires_at FROM blobs WHERE k = ?",
);
const blobPut = db.query("INSERT OR REPLACE INTO blobs (k, content_type, data, expires_at) VALUES (?, ?, ?, ?)");

export function getBlob(key: string): { contentType: string; data: Uint8Array } | undefined {
  const row = blobGet.get(key);
  if (!row || row.expires_at < Date.now()) return undefined;
  return { contentType: row.content_type, data: row.data };
}

export function putBlob(key: string, contentType: string, data: Uint8Array, ttlMs: number) {
  blobPut.run(key, contentType, data, Date.now() + ttlMs);
}

/** Bounded-concurrency map. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!, i);
    }
  });
  await Promise.all(workers);
  return out;
}

export function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} timed out after ${ms}ms`)), ms);
    p.then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); },
    );
  });
}
