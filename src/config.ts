export const config = {
  port: Number(process.env.PORT ?? 8787),
  publicUrl: (process.env.PUBLIC_URL ?? "http://localhost:8787").replace(/\/$/, ""),
  cachePath: process.env.CACHE_PATH ?? "./data/cache.sqlite",
  rentcastKey: process.env.RENTCAST_API_KEY ?? "",
  googleKey: process.env.GOOGLE_MAPS_API_KEY ?? "",
  userAgent: process.env.USER_AGENT ?? "HomesCafe/0.1 (prototype)",
  /** RentCast pages (500 listings each, 1 request each) per new search area per day. */
  maxPages: Math.max(1, Number(process.env.RENTCAST_MAX_PAGES ?? 4)),
  /** Never call RentCast; serve only from cache. For demos and for protecting quota. */
  cacheOnly: process.env.CACHE_ONLY === "1",
};
