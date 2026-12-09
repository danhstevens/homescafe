import { cacheGet, cachePut, DAY } from "../cache.ts";
import type { LatLng } from "../geo.ts";
import { fetchJson, semaphore } from "./http.ts";

export type TravelMode = "drive" | "bike" | "walk";

// Public OSRM servers (free-flow travel times, no traffic). Be gentle: few concurrent calls.
const ENDPOINT: Record<TravelMode, string> = {
  drive: "https://router.project-osrm.org/table/v1/driving",
  bike: "https://routing.openstreetmap.de/routed-bike/table/v1/driving",
  walk: "https://routing.openstreetmap.de/routed-foot/table/v1/driving",
};
const BATCH = 100;
const gate = semaphore(2);

type TableResponse = { code: string; durations?: (number | null)[][] };

const k = (p: LatLng) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`;

/**
 * Free-flow travel minutes from each origin to one destination: null when there is
 * no route, undefined when the router failed for that batch (callers say "unknown").
 * Results are cached per origin/destination pair, so refining a search never re-routes.
 */
export async function travelMinutes(
  origins: LatLng[], dest: LatLng, mode: TravelMode,
  /** Called as each batch lands, so callers can use partial results. */
  onResult?: (i: number, minutes: number | null) => void,
): Promise<(number | null | undefined)[]> {
  const ns = `route:${mode}`;
  const dk = k(dest);
  const out: (number | null | undefined)[] = origins.map((o) => cacheGet<number | null>(ns, `${k(o)}>${dk}`)?.value);
  out.forEach((m, i) => { if (m !== undefined) onResult?.(i, m); });
  const todo = origins.map((o, i) => ({ o, i })).filter(({ i }) => out[i] === undefined);

  const batches: { o: LatLng; i: number }[][] = [];
  for (let i = 0; i < todo.length; i += BATCH) batches.push(todo.slice(i, i + BATCH));

  const settled = await Promise.allSettled(batches.map((batch) => gate(async () => {
    const coords = [...batch.map(({ o }) => `${o.lng.toFixed(5)},${o.lat.toFixed(5)}`), `${dest.lng.toFixed(5)},${dest.lat.toFixed(5)}`].join(";");
    const url = `${ENDPOINT[mode]}/${coords}?destinations=${batch.length}&annotations=duration`;
    const res = await fetchJson<TableResponse>("OSRM", url, { timeoutMs: 25_000 });
    if (res.code !== "Ok" || !res.durations) throw new Error(`OSRM: ${res.code}`);
    batch.forEach(({ o, i }, j) => {
      const sec = res.durations![j]?.[0];
      const min = sec == null ? null : Math.round((sec / 60) * 10) / 10;
      out[i] = min;
      cachePut(ns, `${k(o)}>${dk}`, min, 30 * DAY);
      onResult?.(i, min);
    });
  })));

  const failed = settled.find((r) => r.status === "rejected");
  if (failed && settled.every((r) => r.status === "rejected") && todo.length === origins.length) throw (failed as PromiseRejectedResult).reason;
  return out;
}
