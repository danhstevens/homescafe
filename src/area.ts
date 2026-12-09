import { z } from "zod";
import type { Area } from "./data/rentcast.ts";
import { geocodeArea, type NamedArea, type Rings } from "./data/geocode.ts";
import { districtShape, districtsInState, matchDistricts, type District, type DistrictShape } from "./data/districts.ts";
import { bboxOf, center, distanceToRings, haversine, inBBox, inRings, M_PER_MILE, thinRings, type LatLng } from "./geo.ts";

export class UserError extends Error {}

export const AreaInput = z.object({
  city: z.string().max(60).optional(),
  state: z.string().length(2).optional().describe("2-letter state code"),
  zipCode: z.string().regex(/^\d{5}$/).optional(),
  place: z.string().min(2).max(120).optional()
    .describe('A neighborhood, district or landmark, with its city and state: "Capitol Hill, Denver, CO", "Park Slope, Brooklyn, NY", "Sloan\'s Lake, Denver, CO". Use it whenever the user names one, instead of searching the whole city.'),
  schoolDistrict: z.string().min(2).max(120).optional()
    .describe('A school district to search inside, with state: "Cherry Creek" + state "CO". Spell the name out ("Austin Independent", not AISD). Use it when the district is the only area the user gave.'),
  latitude: z.number().min(18).max(72).optional(),
  longitude: z.number().min(-180).max(-60).optional(),
  radiusMiles: z.number().min(0.25).max(50).optional()
    .describe('With place: only when the user gives a distance ("within 2 miles of Wash Park"); otherwise leave it out. With latitude + longitude: the search radius.'),
}).describe("One of: city + state; zipCode; place (optionally with radiusMiles); schoolDistrict + state; or latitude + longitude + radiusMiles. US only.");
export type AreaArgs = z.infer<typeof AreaInput>;

/** What the map draws for an area that isn't a whole city or ZIP. */
export type AreaShape = {
  rings?: Rings;
  /** With rings: the area is everything within this distance of the outline, not just inside it. */
  withinMiles?: number;
  circle?: LatLng & { radiusMiles: number };
};

export type SearchArea = {
  /** What the listings provider is asked for. For a named place, a circle that covers it. */
  fetch: Area;
  /** Where, as it reads after a count: "in Capitol Hill, Denver, CO", "within 1 mi of Sloan's Lake, Denver, CO". */
  label: string;
  /** Named places: which of the homes fetched around the place are actually in the area. */
  keep?: (p: LatLng) => boolean;
  shape?: AreaShape;
  /** How the area was drawn, when it isn't what the words alone would suggest. */
  note?: string;
};

/** A place too big to cover with one circle is better searched as a city or ZIP. */
const MAX_PLACE_RADIUS = 30;
/** How far "near <a park, a lake, a neighborhood without a mapped boundary>" reaches when the user didn't say. */
const DEFAULT_NEAR_MILES = 1;

const tenth = (mi: number) => Math.max(0.3, Math.ceil(mi * 10) / 10);
const miles = (n: number) => `${n} mi`;

export async function resolveArea(a: AreaArgs): Promise<SearchArea> {
  if (a.latitude != null && a.longitude != null) {
    const radiusMiles = a.radiusMiles ?? 5;
    return {
      fetch: { kind: "radius", latitude: a.latitude, longitude: a.longitude, radiusMiles },
      label: `within ${miles(radiusMiles)} of ${a.latitude.toFixed(3)}, ${a.longitude.toFixed(3)}`,
      shape: { circle: { lat: a.latitude, lng: a.longitude, radiusMiles } },
    };
  }
  if (a.schoolDistrict) return namedDistrict(a.schoolDistrict.trim(), a.state?.toUpperCase());
  if (a.place) return namedPlace(a);
  if (a.zipCode) return { fetch: { kind: "zip", zipCode: a.zipCode }, label: `in ZIP ${a.zipCode}` };
  if (a.city && a.state) return cityArea(a.city.trim(), a.state.toUpperCase());
  throw new UserError("Give an area: city and state, a ZIP code, a neighborhood or named place, a school district and state, or a point with a radius.");
}

const cityArea = (city: string, state: string): SearchArea => ({ fetch: { kind: "city", city, state }, label: `in ${city}, ${state}` });

async function namedPlace(a: AreaArgs): Promise<SearchArea> {
  const said = a.place!.trim();
  // "Capitol Hill" with city Denver, CO alongside: geocode the whole thing.
  const names = (x: string, flags: string) => new RegExp(`\\b${x.replace(/[^\w ]/g, "")}\\b`, flags).test(said);
  const city = a.city?.trim(), state = a.state?.toUpperCase();
  const query = [said, city && !names(city, "i") ? city : null, state && !names(state, "") ? state : null].filter(Boolean).join(", ");
  let g: NamedArea | null;
  try {
    g = await geocodeArea(query);
  } catch (err) {
    console.error("area geocoding failed:", err instanceof Error ? err.message : err);
    throw new UserError(`Couldn't look up "${said}" on the map right now. Try again in a minute, or use a ZIP code or city and state.`);
  }
  if (!g) throw new UserError(`Couldn't find "${said}" on the map. Check the name and include its city and state, or use a ZIP code.`);
  return placeArea(g, a.radiusMiles);
}

/** Pure: a geocoded place (and the distance the user gave, if any) -> the area to search. */
export function placeArea(g: NamedArea, radiusMiles?: number): SearchArea {
  // A whole city is what the listings provider's own city search covers best.
  if (g.kind === "city" && g.state && radiusMiles == null) return cityArea(g.name, g.state);

  if (!g.rings) {
    const r = radiusMiles ?? DEFAULT_NEAR_MILES;
    return {
      fetch: { kind: "radius", latitude: g.center.lat, longitude: g.center.lng, radiusMiles: r },
      label: `within ${miles(r)} of ${g.label}`,
      shape: { circle: { ...g.center, radiusMiles: r } },
      note: radiusMiles != null ? undefined
        : g.kind === "feature" ? `A ${miles(r)} circle around ${g.name}.`
        : `OpenStreetMap has no boundary for ${g.name}, so this is a ${miles(r)} circle around its center, not the neighborhood's exact edges.`,
    };
  }

  const rings = g.rings;
  const vertices = rings.flatMap((ring) => ring.map(([lng, lat]) => ({ lat, lng })));
  const mid = center(bboxOf(vertices)!);
  const reach = Math.max(...vertices.map((v) => haversine(mid, v))) / M_PER_MILE;
  // Homes are in a neighborhood but near a park, so a feature gets a distance even when none was given.
  const r = radiusMiles ?? (g.kind === "feature" ? DEFAULT_NEAR_MILES : 0);
  if (reach + r > MAX_PLACE_RADIUS) throw new UserError(`"${g.label}" is too big to search as one place. Give a city and state, a ZIP code, or a neighborhood.`);
  return {
    fetch: { kind: "radius", latitude: Number(mid.lat.toFixed(5)), longitude: Number(mid.lng.toFixed(5)), radiusMiles: tenth(reach + r) },
    label: r ? `within ${miles(r)} of ${g.label}` : `in ${g.label}`,
    keep: r ? (p) => distanceToRings(p, rings) <= r * M_PER_MILE : (p) => inRings(p, rings),
    shape: { rings, ...(r ? { withinMiles: r } : {}) },
    note: r ? `Measured in a straight line from the mapped outline of ${g.name} (OpenStreetMap).` : `Homes inside the boundary OpenStreetMap maps for ${g.name}.`,
  };
}

/** How many vertices of a district's outline go to the widget; homes are tested against the full boundary. */
const DRAWN_VERTICES = 600;

async function namedDistrict(said: string, state?: string): Promise<SearchArea> {
  if (!state) throw new UserError(`Which state is the "${said}" school district in? Give the 2-letter state code with it.`);
  let found: District[], shape: DistrictShape | null = null;
  try {
    found = matchDistricts(said, await districtsInState(state));
    if (found.length === 1) shape = await districtShape(found[0]!);
  } catch (err) {
    console.error("school district lookup failed:", err instanceof Error ? err.message : err);
    throw new UserError(`Couldn't look up the "${said}" school district right now. Try again in a minute, or search by city and state or a ZIP code.`);
  }
  if (!found.length) throw new UserError(`No school district named "${said}" in ${state} (Census Bureau). Check the district's official name, or search by city and state or a ZIP code.`);
  if (found.length > 1) {
    const some = found.slice(0, 8).map((d) => d.name).join("; ");
    throw new UserError(`"${said}" matches ${found.length} school districts in ${state}: ${some}${found.length > 8 ? "; and more" : ""}. Ask which one and pass its full name. If two share a name, search a city or ZIP code inside the right one and add the district as a must-have.`);
  }
  if (!shape) throw new UserError(`The Census Bureau has no boundary for ${found[0]!.name}. Search by city and state or a ZIP code instead.`);
  return districtArea(found[0]!, shape, state);
}

/** Pure: a school district and its boundary -> the area to search. */
export function districtArea(d: District, shape: DistrictShape, state: string): SearchArea {
  const mid = center(shape.bbox);
  const reach = Math.max(...shape.rings.flatMap((ring) => ring.map(([lng, lat]) => haversine(mid, { lat, lng })))) / M_PER_MILE;
  if (reach > MAX_PLACE_RADIUS) {
    throw new UserError(`${d.name} is too big to search in one go. Search a city or ZIP code inside it and add the district as a must-have.`);
  }
  return {
    fetch: { kind: "radius", latitude: Number(mid.lat.toFixed(5)), longitude: Number(mid.lng.toFixed(5)), radiusMiles: tenth(reach) },
    label: `in ${d.name}, ${state}`,
    keep: (p) => inBBox(p, shape.bbox) && inRings(p, shape.rings),
    shape: { rings: thinRings(shape.rings, DRAWN_VERTICES) },
    note: `Homes inside the Census Bureau's boundary for ${d.name}${d.grades ? ` (grades ${d.grades})` : ""}. That is the district serving the address, not a particular school's attendance zone.`,
  };
}
