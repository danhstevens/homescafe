import { config } from "../config.ts";

export class UpstreamError extends Error {
  constructor(readonly source: string, message: string, readonly status?: number) {
    super(`${source}: ${message}`);
  }
}

/** A dropped connection or a gateway error: worth asking again. A timeout, a 4xx or a bad answer is not. */
const DROPPED = new Set(["ECONNRESET", "ECONNREFUSED", "ConnectionClosed", "ConnectionRefused", "FailedToOpenSocket"]);
const transient = (err: unknown) => (err instanceof UpstreamError ? [502, 503, 504].includes(err.status ?? 0) : DROPPED.has((err as { code?: string } | null)?.code ?? ""));

/** `retries`: extra attempts, a moment apart, when the connection drops or the source answers 502-504. Off unless asked for. */
export async function fetchJson<T>(source: string, url: string, init: RequestInit & { timeoutMs?: number; retries?: number } = {}): Promise<T> {
  const { retries = 0, ...once } = init;
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchJsonOnce<T>(source, url, once);
    } catch (err) {
      if (attempt >= retries || !transient(err)) throw err;
      await Bun.sleep(300 * (attempt + 1));
    }
  }
}

async function fetchJsonOnce<T>(source: string, url: string, init: RequestInit & { timeoutMs?: number }): Promise<T> {
  const { timeoutMs = 20_000, ...rest } = init;
  const res = await fetch(url, {
    ...rest,
    headers: { "User-Agent": config.userAgent, Accept: "application/json", ...(rest.headers ?? {}) },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new UpstreamError(source, `HTTP ${res.status}`, res.status);
  const text = await res.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new UpstreamError(source, `non-JSON response: ${text.slice(0, 120)}`);
  }
}

/** Serializes calls with a minimum gap, for APIs with per-second usage policies. */
export function throttle(minGapMs: number) {
  let last = 0;
  let chain: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(async () => {
      const wait = last + minGapMs - Date.now();
      if (wait > 0) await Bun.sleep(wait);
      last = Date.now();
      return fn();
    });
    chain = run.catch(() => undefined);
    return run;
  };
}

/** Limits concurrent calls to a shared upstream across all requests. */
export function semaphore(max: number) {
  let active = 0;
  const queue: (() => void)[] = [];
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active >= max) await new Promise<void>((r) => queue.push(r));
    active++;
    try {
      return await fn();
    } finally {
      active--;
      queue.shift()?.();
    }
  };
}

/** Dedupes concurrent fetches of the same key (e.g. two searches warming the same tile). */
export function singleFlight<T>() {
  const inflight = new Map<string, Promise<T>>();
  return (key: string, fn: () => Promise<T>): Promise<T> => {
    const hit = inflight.get(key);
    if (hit) return hit;
    const p = fn().finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  };
}
