import L from "leaflet";
import { useEffect, useRef } from "preact/hooks";
import type { Anchor, HomeCard, SearchResult } from "../src/search.ts";
import type { Criterion } from "../src/engine/ledger.ts";

/**
 * Our own map, so the model has no reason to draw one: every home on screen as a
 * price pin, plus the places the criteria are measured from (commute and distance
 * targets). Clicking a pin selects its card; hovering a card lifts its pin.
 */
export type PinKind = "match" | "unsure" | "near" | "off";
/** `tag` prefixes the pin's label, e.g. the column letter in a comparison. */
export type Pin = { home: HomeCard; kind: PinKind; tag?: string };

const ORIGIN = (window as unknown as { HOMESCAFE_ORIGIN?: string }).HOMESCAFE_ORIGIN ?? "";
const ATTRIBUTION = "Esri, HERE, Garmin, © OpenStreetMap contributors";
const M_PER_MILE = 1609.344;
const LABEL_ZOOM = 14;
/** Pins that always show a price: the cards visible inline. */
const MAJOR = 6;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function short(n: number, intent: "buy" | "rent") {
  if (intent === "rent") return `$${n >= 10_000 ? `${Math.round(n / 1000)}K` : n.toLocaleString()}`;
  return n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M` : `$${Math.round(n / 1000)}K`;
}

const baseZ = (kind: PinKind, major: boolean) => ({ off: 0, near: 100, unsure: 150, match: 200 })[kind] + (major ? 500 : 0);

function pinLabel(h: HomeCard, intent: "buy" | "rent") {
  if (h.units) return `${h.units.length} units`;
  if (h.offMarket) return h.estimate ? `~${short(h.estimate.value, intent)}` : "•";
  return h.price != null ? short(h.price, intent) : "•";
}

export function HomesMap({ pins, anchors, area, ledger, intent, theme, selected, hovered, onSelect, tall }: {
  pins: Pin[]; anchors: Anchor[]; area?: SearchResult["area"]; ledger: Criterion[]; intent: "buy" | "rent"; theme: "light" | "dark";
  selected: string | null; hovered: string | null; onSelect: (id: string) => void; tall: boolean;
}) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const tiles = useRef<L.LayerGroup | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const markers = useRef(new Map<string, L.Marker>());
  const select = useRef(onSelect);
  select.current = onSelect;
  // Re-fit when the map changes size (e.g. Expand), unless the user has moved it.
  const view = useRef<{ fit: () => void; moved: boolean; fitting: boolean }>({ fit: () => {}, moved: false, fitting: false });

  // Create once.
  useEffect(() => {
    const m = L.map(el.current!, { scrollWheelZoom: false, zoomControl: true, attributionControl: true });
    m.attributionControl.setPrefix(false);
    layer.current = L.layerGroup().addTo(m);
    map.current = m;
    // Zoomed out, only the leading homes carry a price; the rest are dots until you zoom in.
    const labels = () => el.current?.classList.toggle("labels-all", m.getZoom() >= LABEL_ZOOM);
    m.on("zoomend", labels);
    const userMove = () => { if (!view.current.fitting) view.current.moved = true; };
    m.on("dragstart", userMove).on("zoomstart", userMove);
    const ro = new ResizeObserver(() => { m.invalidateSize(); if (!view.current.moved) view.current.fit(); });
    ro.observe(el.current!);
    return () => { ro.disconnect(); m.remove(); };
  }, []);

  // Basemap follows the host theme.
  useEffect(() => {
    tiles.current?.remove();
    const opts = { maxZoom: 19, maxNativeZoom: 16, detectRetina: false };
    tiles.current = L.layerGroup([
      L.tileLayer(`${ORIGIN}/tiles/${theme}/base/{z}/{x}/{y}`, { ...opts, attribution: ATTRIBUTION }),
      L.tileLayer(`${ORIGIN}/tiles/${theme}/ref/{z}/{x}/{y}`, { ...opts, pane: "overlayPane" }),
    ]).addTo(map.current!);
  }, [theme]);

  // Pins and anchors follow the result.
  useEffect(() => {
    const m = map.current!, g = layer.current!;
    g.clearLayers();
    markers.current.clear();
    const pts: L.LatLng[] = [];

    // The area searched, when it's a named place or a circle: the map always shows all of it.
    if (area?.rings) {
      const outline = L.polyline(area.rings.map((ring) => ring.map(([lng, lat]) => L.latLng(lat, lng))), { className: "map-area", interactive: false }).addTo(g);
      pts.push(outline.getBounds().getSouthWest(), outline.getBounds().getNorthEast());
    } else if (area?.circle) {
      const { lat, lng, radiusMiles } = area.circle;
      L.circle([lat, lng], { radius: radiusMiles * M_PER_MILE, className: "map-area", interactive: false }).addTo(g);
      // A circle's bounds need a projected map; the same box by hand works before the first view is set.
      const dLat = (radiusMiles * M_PER_MILE) / 111_320, dLng = dLat / Math.cos((lat * Math.PI) / 180);
      pts.push(L.latLng(lat - dLat, lng - dLng), L.latLng(lat + dLat, lng + dLng));
    }

    for (const a of anchors) {
      const c = ledger.find((x) => x.id === a.criterionId);
      const at = L.latLng(a.lat, a.lng);
      if (c?.check.kind === "distance") {
        L.circle(at, { radius: c.check.withinMiles * M_PER_MILE, className: "map-radius", interactive: false }).addTo(g);
      }
      L.marker(at, {
        icon: L.divIcon({ className: "anchor-wrap", html: `<span class="anchor-pin" title="${esc(a.label)}">★</span><span class="anchor-label">${esc(a.label.split(",")[0]!)}</span>`, iconSize: [0, 0] }),
        keyboard: false, zIndexOffset: 1000,
      }).addTo(g);
      pts.push(at);
    }

    // Leading homes: the first few matches (or, with none, unverified homes, then near misses).
    const leadKind = (["match", "unsure", "near"] as const).find((k) => pins.some((x) => x.kind === k));
    const lead = pins.filter((p) => p.kind === leadKind).slice(0, MAJOR);
    const major = new Set(lead.map((p) => p.home.id));
    for (const { home: h, kind, tag } of pins) {
      if (h.latitude == null || h.longitude == null) continue;
      const at = L.latLng(h.latitude, h.longitude);
      const title = `${pinLabel(h, intent)}, ${h.units ? h.building ?? h.address : h.address}${h.nearMiss ? ` (misses ${h.nearMiss.label})` : h.offMarket ? " (not on the market)" : ""}`;
      const mk = L.marker(at, {
        icon: L.divIcon({
          className: "mpin-wrap", iconSize: [0, 0],
          html: `<span class="mk k-${kind}${major.has(h.id) ? " major" : ""}"><span class="mpin">${tag ? `<b>${esc(tag)}</b> ` : ""}${esc(pinLabel(h, intent))}</span><span class="mdot"></span></span>`,
        }),
        riseOnHover: true, title, alt: title, zIndexOffset: baseZ(kind, major.has(h.id)),
      }).on("click", () => select.current(h.id)).addTo(g);
      markers.current.set(h.id, mk);
      pts.push(at);
    }

    view.current.fit = () => {
      view.current.fitting = true;
      if (pts.length === 1) m.setView(pts[0]!, 14, { animate: false });
      else if (pts.length) m.fitBounds(L.latLngBounds(pts), { padding: [28, 28], maxZoom: 15, animate: false });
      else m.setView([39.5, -98.35], 4, { animate: false });
      view.current.fitting = false;
      el.current?.classList.toggle("labels-all", m.getZoom() >= LABEL_ZOOM);
    };
    view.current.moved = false;
    view.current.fit();
  }, [pins, anchors, area, ledger, intent]);

  // Highlight without rebuilding.
  useEffect(() => {
    for (const [id, mk] of markers.current) {
      const node = mk.getElement()?.querySelector(".mk");
      if (!node) continue;
      const on = id === selected || id === hovered;
      node.classList.toggle("hot", on);
      const kind = (["match", "near", "off"] as const).find((k) => node.classList.contains(`k-${k}`))!;
      mk.setZIndexOffset(on ? 3000 : baseZ(kind, node.classList.contains("major")));
    }
  }, [selected, hovered, pins]);

  // A pin picked from a card scrolls into view on the map.
  useEffect(() => {
    const mk = selected ? markers.current.get(selected) : undefined;
    if (mk && map.current && !map.current.getBounds().pad(-0.1).contains(mk.getLatLng())) {
      view.current.moved = true;
      map.current.panTo(mk.getLatLng());
    }
  }, [selected]);

  return (
    <div class={`map-wrap${tall ? " tall" : ""}`}>
      <div ref={el} class="map" role="region" aria-label="Map of the homes shown" />
      <div class="map-legend" aria-hidden="true">
        {pins.some((p) => p.kind === "match" && !p.tag) && <span><i class="lg lg-match" />Fits</span>}
        {pins.some((p) => p.kind === "unsure") && <span><i class="lg lg-unsure" />Unverified</span>}
        {pins.some((p) => p.kind === "near") && <span><i class="lg lg-near" />Misses one</span>}
        {pins.some((p) => p.kind === "off") && <span><i class="lg lg-off" />Not on the market</span>}
        {anchors.length > 0 && <span><i class="lg lg-anchor">★</i>{anchors.length === 1 ? "Your destination" : "Your places"}</span>}
        {(area?.rings || area?.circle) && <span><i class="lg lg-area" />{area.withinMiles ? `Searched ${area.withinMiles} mi around this` : "Area searched"}</span>}
      </div>
    </div>
  );
}
