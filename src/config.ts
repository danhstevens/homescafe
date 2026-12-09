export const config = {
  port: Number(process.env.PORT ?? 8787),
  publicUrl: (process.env.PUBLIC_URL ?? "http://localhost:8787").replace(/\/$/, ""),
  cachePath: process.env.CACHE_PATH ?? "./data/cache.sqlite",
  /** National OpenStreetMap places extract (scripts/build-places.sh); live Overpass if missing. */
  placesPath: process.env.PLACES_PATH ?? "./data/places.sqlite",
  rentcastKey: process.env.RENTCAST_API_KEY ?? "",
  googleKey: process.env.GOOGLE_MAPS_API_KEY ?? "",
  userAgent: process.env.USER_AGENT ?? "HomesCafe/0.1 (prototype)",
  /** RentCast pages (500 listings each, 1 request each) per new search area per day. */
  maxPages: Math.max(1, Number(process.env.RENTCAST_MAX_PAGES ?? 4)),
  /** Never call RentCast; serve only from cache. For demos and for protecting quota. */
  cacheOnly: process.env.CACHE_ONLY === "1",
  /** How long a search waits for computed checks (commute, flood, places) before answering. */
  enrichBudgetMs: Number(process.env.ENRICH_BUDGET_MS ?? 20_000),
  /** Max new RentCast property-record lookups (garage, pool, stories) per search. */
  recordBudget: Number(process.env.RENTCAST_RECORD_BUDGET ?? 30),
  /** Property-record pages (500 homes, 1 request each) per area for homes that aren't listed. */
  recordPages: Math.max(1, Number(process.env.RENTCAST_RECORD_PAGES ?? 2)),
  /** Max new value/rent estimates (1 request each) per search, for unlisted homes on screen. */
  estimateBudget: Number(process.env.RENTCAST_ESTIMATE_BUDGET ?? 10),
  /** RentCast plan allowance per billing period; the meter warns as usage approaches it. */
  rentcastMonthlyCap: Number(process.env.RENTCAST_MONTHLY_CAP ?? 1000),
  /** Day of the month the RentCast billing cycle starts (UTC). */
  rentcastCycleDay: Math.min(28, Math.max(1, Number(process.env.RENTCAST_CYCLE_DAY ?? 1))),
};
