// TEST-ONLY stand-in for the network. `answer` handles the requests a test expects and
// returns undefined for the rest, which still throw (see setup.ts).
import { spyOn } from "bun:test";

type Answer = (url: URL, init?: RequestInit) => Response | Promise<Response> | undefined;

export function stubNet(answer: Answer) {
  const saved = globalThis.fetch;
  const calls: { url: URL; init?: RequestInit }[] = [];
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    const res = answer(url, init);
    if (res === undefined) return saved(input as string, init);
    calls.push({ url, init });
    return res;
  }) as unknown as typeof fetch;
  return {
    calls,
    /** Query parameters of each request, in order. */
    queries: () => calls.map((c) => Object.fromEntries(c.url.searchParams)),
    restore() { globalThis.fetch = saved; },
  };
}

/**
 * The geocoder spaces its requests a second apart (Nominatim's usage policy). Tests record the
 * waits instead of sitting through them. Call `restore()` when the test ends.
 */
export function skipWaits() {
  const waits: number[] = [];
  const spy = spyOn(Bun, "sleep").mockImplementation((async (ms: number) => { waits.push(ms); }) as unknown as typeof Bun.sleep);
  return { waits, restore: () => spy.mockRestore() };
}
