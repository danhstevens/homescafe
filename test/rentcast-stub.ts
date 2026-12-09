// TEST-ONLY stand-in for api.rentcast.io. Every other host still throws (see setup.ts).
import { spyOn } from "bun:test";
import { config } from "../src/config.ts";

type Handler = (url: URL) => Response | Promise<Response>;

/** Routes RentCast requests to `handler` and records them. Call `restore()` when the test ends. */
export function stubRentcast(handler: Handler) {
  const saved = { key: config.rentcastKey, cacheOnly: config.cacheOnly, fetch: globalThis.fetch };
  const log = spyOn(console, "log").mockImplementation(() => {}); // the meter logs every request
  const calls: URL[] = [];
  config.rentcastKey = "test-key";
  config.cacheOnly = false;
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.host !== "api.rentcast.io") return saved.fetch(input as string, init);
    calls.push(url);
    return handler(url);
  }) as unknown as typeof fetch;
  return {
    calls,
    /** Request paths with their query, e.g. "/listings/sale?zipCode=80202&offset=0". */
    paths: () => calls.map((u) => decodeURIComponent(u.pathname.replace("/v1", "") + u.search)),
    restore() {
      Object.assign(config, { rentcastKey: saved.key, cacheOnly: saved.cacheOnly });
      globalThis.fetch = saved.fetch;
      log.mockRestore();
    },
  };
}

/** A RentCast list response; `total` is the X-Total-Count header the first page carries. */
export function page(rows: unknown[], total?: number): Response {
  return new Response(JSON.stringify(rows), { headers: total == null ? {} : { "X-Total-Count": String(total) } });
}
