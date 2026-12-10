import { useState } from "preact/hooks";
import type { HomeCard } from "../src/search.ts";
import type { Status } from "../src/engine/evaluate.ts";

export const ICON: Record<Status, string> = { met: "✓", missed: "✕", unknown: "?" };

export function fmtPrice(n: number | undefined, intent: "buy" | "rent") {
  if (n == null) return "Price n/a";
  if (intent === "rent") return `$${n.toLocaleString()}/mo`;
  return n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(2)}M` : `$${Math.round(n / 1000)}K`;
}

export function Photo({ home }: { home: HomeCard }) {
  const p = home.photos;
  const [kind, setKind] = useState<"sv" | "sat">(p?.streetView ? "sv" : "sat");
  const [failed, setFailed] = useState(false);
  const [noStreet, setNoStreet] = useState(false);
  if (!p || failed) return <div class="photo photo-none">No photo</div>;
  const src = kind === "sv" && p.streetView ? p.streetView : p.satellite;
  return (
    <div class="photo">
      <img src={src} alt={`${kind === "sv" ? "Street view" : "Satellite view"} of ${home.address}`} loading="lazy"
        onError={() => (kind === "sv" ? (setNoStreet(true), setKind("sat")) : setFailed(true))} />
      {kind === "sat" && <span class="pin" aria-hidden="true" />}
      {p.streetView && !noStreet && (
        <button class="photo-toggle" onClick={() => setKind(kind === "sv" ? "sat" : "sv")}>
          {kind === "sv" ? "Satellite" : "Street"}
        </button>
      )}
      <span class="attrib">{kind === "sv" ? "Google Street View" : "Esri, Maxar"}</span>
    </div>
  );
}
