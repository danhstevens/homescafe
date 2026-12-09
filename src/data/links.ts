import type { Listing } from "./rentcast.ts";

/**
 * Address-search links the user opens themselves. The server never fetches
 * these sites (their terms prohibit automated access).
 */
export function portalLinks(l: Listing): { label: string; href: string }[] {
  const addr = l.formattedAddress || [l.addressLine1, l.city, l.state, l.zipCode].filter(Boolean).join(", ");
  const zillowSlug = addr.replace(/[#,]/g, "").trim().replace(/\s+/g, "-");
  return [
    { label: "Search on Zillow", href: `https://www.zillow.com/homes/${encodeURIComponent(zillowSlug)}_rb/` },
    { label: "Search on Google", href: `https://www.google.com/search?q=${encodeURIComponent(addr)}` },
  ];
}
