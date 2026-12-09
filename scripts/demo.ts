// Runs the Denver demo search in-process and prints the text summary and timings.
// Also warms the cache: run it on the server before a demo.
//   bun scripts/demo.ts            (CACHE_ONLY=1 to forbid RentCast calls)
import { runSearch, type SearchArgs } from "../src/search.ts";
import { summarize } from "../src/summary.ts";

export const DEMO: SearchArgs = {
  area: { city: "Denver", state: "CO" },
  intent: "buy",
  market: "listed",
  sort: "fit",
  criteria: [
    { label: "3+ beds", tier: "listed", mode: "filter", check: { kind: "field", field: "bedrooms", op: ">=", value: 3 } },
    { label: "Under $750K", tier: "listed", mode: "filter", check: { kind: "field", field: "price", op: "<=", value: 750000 } },
    { label: "Under 30 min to downtown at rush hour", tier: "computed", mode: "filter", check: { kind: "commute", to: "Union Station, Denver, CO", maxMinutes: 30, mode: "drive", rushHour: true } },
    { label: "Not in a flood zone", tier: "computed", mode: "filter", check: { kind: "flood", avoid: "high" } },
    { label: "Near a trailhead", tier: "computed", mode: "preference", weight: 3, check: { kind: "near", place: "trailhead", withinMiles: 1 } },
    { label: "Garage", tier: "listed", mode: "preference", weight: 3, check: { kind: "record", feature: "garage" } },
    { label: "Quiet street", tier: "judged", mode: "preference", check: { kind: "busyRoad", minFeet: 500 } },
  ],
};

if (import.meta.main) {
  const t0 = performance.now();
  const r = await runSearch(DEMO);
  console.log(summarize(r));
  console.log(`\n${Math.round(performance.now() - t0)} ms; ${r.results.length} cards, ${r.nearMisses.length} near misses, ${r.relaxations.length} relaxations`);
  console.log("ledger notes:", r.ledger.map((c) => `${c.id}: ${c.note ?? "-"}`).join(" | "));
  console.log("anchors:", JSON.stringify(r.anchors));
  console.log("first card photos:", JSON.stringify(r.results[0]?.photos));
}
