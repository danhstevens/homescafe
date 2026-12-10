/** Small geometry helpers. Coordinates are WGS84 degrees; distances are meters. */

export type LatLng = { lat: number; lng: number };
export type BBox = { minLat: number; minLng: number; maxLat: number; maxLng: number };

const R = 6371_008.8;
const rad = (d: number) => (d * Math.PI) / 180;

export const M_PER_MILE = 1609.344;
export const M_PER_FOOT = 0.3048;

export function haversine(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function bboxOf(points: LatLng[]): BBox | undefined {
  if (!points.length) return undefined;
  const b = { minLat: Infinity, minLng: Infinity, maxLat: -Infinity, maxLng: -Infinity };
  for (const p of points) {
    b.minLat = Math.min(b.minLat, p.lat); b.maxLat = Math.max(b.maxLat, p.lat);
    b.minLng = Math.min(b.minLng, p.lng); b.maxLng = Math.max(b.maxLng, p.lng);
  }
  return b;
}

export function expand(b: BBox, meters: number): BBox {
  const dLat = meters / 111_320;
  const dLng = meters / (111_320 * Math.cos(rad((b.minLat + b.maxLat) / 2)));
  return { minLat: b.minLat - dLat, maxLat: b.maxLat + dLat, minLng: b.minLng - dLng, maxLng: b.maxLng + dLng };
}

const COMPASS = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"] as const;

/** Which way `to` lies from `from`, in eight compass words: "northeast". */
export function compass(from: LatLng, to: LatLng): string {
  const dy = to.lat - from.lat, dx = (to.lng - from.lng) * Math.cos(rad((from.lat + to.lat) / 2));
  const deg = (Math.atan2(dx, dy) * 180) / Math.PI;
  return COMPASS[Math.round(((deg + 360) % 360) / 45) % 8]!;
}

export function center(b: BBox): LatLng {
  return { lat: (b.minLat + b.maxLat) / 2, lng: (b.minLng + b.maxLng) / 2 };
}

/** Fixed grid tiles so different searches share cached area data. */
export function tilesFor(b: BBox, size: number): { key: string; bbox: BBox }[] {
  const out: { key: string; bbox: BBox }[] = [];
  for (let y = Math.floor(b.minLat / size); y <= Math.floor(b.maxLat / size); y++) {
    for (let x = Math.floor(b.minLng / size); x <= Math.floor(b.maxLng / size); x++) {
      const bbox = { minLat: y * size, minLng: x * size, maxLat: (y + 1) * size, maxLng: (x + 1) * size };
      out.push({ key: `${size}:${x}:${y}`, bbox });
    }
  }
  return out;
}

/** Local equirectangular projection to meters around a reference latitude. Fine at neighborhood scale. */
function project(p: LatLng, refLat: number): [number, number] {
  return [rad(p.lng) * R * Math.cos(rad(refLat)), rad(p.lat) * R];
}

/** Distance from p to the polyline, in meters. */
export function distanceToPath(p: LatLng, path: LatLng[]): number {
  const [px, py] = project(p, p.lat);
  let best = Infinity;
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = project(path[i - 1]!, p.lat);
    const [bx, by] = project(path[i]!, p.lat);
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
    const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
    if (d < best) best = d;
  }
  if (path.length === 1) best = haversine(p, path[0]!);
  return best;
}

/** Even-odd point in polygon over all rings (outer rings and holes alike), [lng, lat] pairs. */
export function inRings(p: LatLng, rings: [number, number][][]): boolean {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i]!;
      const [xj, yj] = ring[j]!;
      if ((yi > p.lat) !== (yj > p.lat) && p.lng < ((xj - xi) * (p.lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

export function inBBox(p: LatLng, b: BBox): boolean {
  return p.lat >= b.minLat && p.lat <= b.maxLat && p.lng >= b.minLng && p.lng <= b.maxLng;
}

/** Meters from p to the nearest point of the box (0 inside). */
export function distanceToBBox(p: LatLng, b: BBox): number {
  const lat = Math.max(b.minLat, Math.min(b.maxLat, p.lat));
  const lng = Math.max(b.minLng, Math.min(b.maxLng, p.lng));
  return haversine(p, { lat, lng });
}

/** Bucket items into a lat/lng grid for nearest-neighbor lookups. */
export class GridIndex<T> {
  private cells = new Map<string, T[]>();
  constructor(private cell: number) {}
  private key(x: number, y: number) { return `${x}:${y}`; }
  add(b: BBox, item: T) {
    for (let y = Math.floor(b.minLat / this.cell); y <= Math.floor(b.maxLat / this.cell); y++) {
      for (let x = Math.floor(b.minLng / this.cell); x <= Math.floor(b.maxLng / this.cell); x++) {
        const k = this.key(x, y);
        const list = this.cells.get(k);
        if (list) list.push(item); else this.cells.set(k, [item]);
      }
    }
  }
  /** Candidates whose cells fall within `rings` cells of p. Items may repeat. */
  near(p: LatLng, rings: number): T[] {
    const cx = Math.floor(p.lng / this.cell), cy = Math.floor(p.lat / this.cell);
    const out: T[] = [];
    for (let y = cy - rings; y <= cy + rings; y++) {
      for (let x = cx - rings; x <= cx + rings; x++) {
        const list = this.cells.get(this.key(x, y));
        if (list) out.push(...list);
      }
    }
    return out;
  }
}

export const fmtMiles = (m: number) => {
  const mi = m / M_PER_MILE;
  return mi < 0.1 ? `${Math.round(m / M_PER_FOOT).toLocaleString()} ft` : `${mi < 10 ? mi.toFixed(1) : Math.round(mi)} mi`;
};

/** Meters from p to an area given as rings of [lng, lat] (0 inside, holes excluded). */
export function distanceToRings(p: LatLng, rings: [number, number][][]): number {
  if (inRings(p, rings)) return 0;
  let best = Infinity;
  for (const ring of rings) {
    const d = distanceToPath(p, ring.map(([lng, lat]) => ({ lat, lng })));
    if (d < best) best = d;
  }
  return best;
}

/** Douglas-Peucker on a ring of [lng, lat], tolerance in meters. Keeps the endpoints. */
export function simplifyRing(ring: [number, number][], tolerance: number): [number, number][] {
  if (ring.length <= 4) return ring;
  const refLat = ring[0]![1];
  const pts = ring.map(([lng, lat]) => project({ lat, lng }, refLat));
  const keep = new Uint8Array(ring.length);
  keep[0] = keep[ring.length - 1] = 1;
  const stack: [number, number][] = [[0, ring.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [ax, ay] = pts[a]!, [bx, by] = pts[b]!;
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    let far = -1, farD = tolerance;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = pts[i]!;
      const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
      const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
      if (d > farD) { far = i; farD = d; }
    }
    if (far > 0) { keep[far] = 1; stack.push([a, far], [far, b]); }
  }
  return ring.filter((_, i) => keep[i]);
}

/**
 * Thins outline rings until they total at most `max` vertices, for drawing and for sending
 * to the widget. Coordinates are rounded to 5 decimals (about a meter).
 */
export function thinRings(raw: [number, number][][], max: number): [number, number][][] {
  let rings = raw;
  for (const meters of [15, 40, 120, 400]) {
    if (rings.reduce((n, r) => n + r.length, 0) <= max) break;
    rings = raw.map((r) => simplifyRing(r, meters));
  }
  return rings.filter((r) => r.length >= 4).map((r) => r.map(([lng, lat]) => [Number(lng.toFixed(5)), Number(lat.toFixed(5))] as [number, number]));
}
