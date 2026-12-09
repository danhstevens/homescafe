import { render } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { connectBridge, type Bridge } from "./bridge.ts";
import type { HomeCard, SearchResult } from "../src/search.ts";
import type { Criterion, CriterionInput } from "../src/engine/ledger.ts";
import type { Status } from "../src/engine/evaluate.ts";
import type { Relaxation } from "../src/engine/relax.ts";
import { HomesMap, type Pin } from "./map.tsx";
import { priceContextText, type PriceContext } from "../src/engine/pricing.ts";

type Selection = { id: string; from: "map" | "card" } | null;
type PickProps = { selected: Selection; onPick: (id: string) => void; onHover: (id: string | null) => void };

const ICON: Record<Status, string> = { met: "✓", missed: "✕", unknown: "?" };
const INLINE_CARDS = 6;

function fmtPrice(n: number | undefined, intent: "buy" | "rent") {
  if (n == null) return "Price n/a";
  if (intent === "rent") return `$${n.toLocaleString()}/mo`;
  return n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(2)}M` : `$${Math.round(n / 1000)}K`;
}

const counts = (c: Criterion) => !c.declined && c.check.kind !== "other";

/** "$425K–$599K", "2–3 bd": a range when values differ. */
function range(vals: (number | undefined)[], fmt: (n: number) => string): string | undefined {
  const v = vals.filter((x): x is number => x != null);
  if (!v.length) return undefined;
  const lo = Math.min(...v), hi = Math.max(...v);
  return lo === hi ? fmt(lo) : `${fmt(lo)}–${fmt(hi)}`;
}
const UNITS_SHOWN = 3;

/** "$412/sqft · 12% below similar · was $515K": price against other listings in this search. */
function PriceNote({ x, price, intent }: { x: PriceContext; price?: number; intent: "buy" | "rent" }) {
  const parts: preact.ComponentChildren[] = [];
  if (x.ppsf != null) parts.push(intent === "rent" ? `$${x.ppsf.toFixed(2)}/sqft` : `$${x.ppsf.toLocaleString()}/sqft`);
  if (x.pctVsMedian != null) {
    const p = x.pctVsMedian;
    parts.push(x.suspect ? "size or price looks off"
      : Math.abs(p) < 3 ? "about median for similar"
      : <><b class={p < 0 ? "below" : "above"}>{Math.abs(p)}% {p < 0 ? "below" : "above"}</b> similar</>);
  }
  if (x.previous && price != null) parts.push(`${x.previous.price > price ? "was" : "listed before at"} ${fmtPrice(x.previous.price, intent)} (${new Date(x.previous.date).toLocaleString("en-US", { month: "short", timeZone: "UTC" })} '${x.previous.date.slice(2, 4)})`);
  if (x.daysOnMarket != null && x.medianDays != null && x.daysOnMarket >= 60 && x.daysOnMarket >= 2 * x.medianDays) parts.push(`${x.daysOnMarket} days listed`);
  if (!parts.length) return null;
  return (
    <div class="price-ctx" title={priceContextText(x, intent)}>
      {parts.map((p, i) => <>{i > 0 && " · "}{p}</>)}
    </div>
  );
}

function UnitList({ units, intent, openLink }: { units: HomeCard[]; intent: "buy" | "rent"; openLink: (h: string) => void }) {
  const [all, setAll] = useState(false);
  const sorted = [...units].sort((a, b) => (a.price ?? Infinity) - (b.price ?? Infinity));
  const list = all ? sorted : sorted.slice(0, UNITS_SHOWN);
  return (
    <ul class="units">
      {list.map((u) => (
        <li key={u.id}>
          <span class="u-name">{u.unit ?? u.address}</span>
          <span class="u-price">{u.offMarket ? (u.estimate ? `Est. ${fmtPrice(u.estimate.value, intent)}` : "n/a") : fmtPrice(u.price, intent)}</span>
          {u.links[0] ? <a href={u.links[0].href} onClick={(e) => { e.preventDefault(); openLink(u.links[0]!.href); }} title={u.links[0].label}>↗</a> : <span />}
          <span class="u-facts">{[u.bedrooms != null && `${u.bedrooms} bd`, u.bathrooms != null && `${u.bathrooms} ba`, u.squareFootage && `${u.squareFootage.toLocaleString()} sqft`].filter(Boolean).join(" · ")}</span>
        </li>
      ))}
      {sorted.length > UNITS_SHOWN && (
        <li class="u-more"><button onClick={() => setAll(!all)}>{all ? "Show fewer" : `+${sorted.length - UNITS_SHOWN} more units`}</button></li>
      )}
    </ul>
  );
}

function toInput(c: Criterion): CriterionInput {
  return { id: c.id, label: c.label, tier: c.tier, mode: c.mode, weight: c.weight, check: c.check, proxy: c.proxy };
}

// ---------------------------------------------------------------- ledger

function Chip({ c, busy, onToggle, onRemove, onInfo, open }: {
  c: Criterion; busy: boolean; open: boolean;
  onToggle: () => void; onRemove: () => void; onInfo: () => void;
}) {
  const pending = Boolean(c.note) && counts(c);
  return (
    <span class={`chip tier-${c.tier} mode-${c.mode}${c.declined ? " declined" : ""}${open ? " open" : ""}`}>
      {c.declined
        ? <span class="chip-mode">Not used</span>
        : <button class="chip-mode" disabled={busy} onClick={onToggle}
            title={c.mode === "filter" ? "Must-have: homes that miss it are left out. Click to make it a nice-to-have." : "Nice-to-have: affects ranking only. Click to make it a must-have."}>
            {c.mode === "filter" ? "Must" : "Nice"}
          </button>}
      <button class="chip-label" onClick={onInfo} aria-expanded={open} title="How this is checked">
        {c.label}{(c.note || c.check.kind === "other") && <span class={`chip-flag${pending ? " warn" : ""}`}>{pending ? "!" : "?"}</span>}
      </button>
      <button class="chip-x" disabled={busy} onClick={onRemove} aria-label={`Remove ${c.label}`} title="Remove">×</button>
    </span>
  );
}

const TIER_TEXT: Record<Criterion["tier"], string> = {
  listed: "Listed: from the listing or public records",
  computed: "Computed: measured from map and government data",
  judged: "Judged: a matter of taste we can't measure directly",
};

function Ledger({ ledger, busy, onChange }: { ledger: Criterion[]; busy: boolean; onChange: (next: Criterion[]) => void }) {
  const [info, setInfo] = useState<string | null>(null);
  if (!ledger.length) return null;
  const shown = ledger.find((c) => c.id === info);
  return (
    <div class="ledger-wrap">
      <div class="ledger" aria-label="Your criteria">
        {ledger.map((c) => (
          <Chip key={c.id} c={c} busy={busy} open={info === c.id}
            onInfo={() => setInfo(info === c.id ? null : c.id)}
            onToggle={() => onChange(ledger.map((x) => (x.id === c.id ? { ...x, mode: x.mode === "filter" ? "preference" : "filter" } : x)))}
            onRemove={() => onChange(ledger.filter((x) => x.id !== c.id))} />
        ))}
      </div>
      {shown && (
        <div class="chip-info">
          <strong>{shown.label}</strong> · {TIER_TEXT[shown.tier]}{shown.proxy ? ` (proxy: ${shown.proxy})` : ""}
          {shown.method && <div>{shown.method}</div>}
          {shown.note && <div class="chip-note">{shown.note}</div>}
        </div>
      )}
    </div>
  );
}

function Relaxations({ items, busy, onApply }: { items: Relaxation[]; busy: boolean; onApply: (r: Relaxation) => void }) {
  if (!items.length) return null;
  return (
    <div class="relax">
      <span class="relax-title">What would open this up</span>
      {items.slice(0, 4).map((r) => (
        <button key={`${r.criterionId}-${r.label}`} class="relax-btn" disabled={busy} onClick={() => onApply(r)}>
          {r.label} <span class="relax-n">+{r.adds.toLocaleString()}{r.atLeast ? "+" : ""}</span>
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- cards

function Photo({ home }: { home: HomeCard }) {
  const p = home.photos;
  const [kind, setKind] = useState<"sv" | "sat">(p?.streetView ? "sv" : "sat");
  const [failed, setFailed] = useState(false);
  if (!p || failed) return <div class="photo photo-none">No photo</div>;
  const src = kind === "sv" && p.streetView ? p.streetView : p.satellite;
  return (
    <div class="photo">
      <img src={src} alt={`${kind === "sv" ? "Street view" : "Satellite view"} of ${home.address}`} loading="lazy"
        onError={() => (kind === "sv" ? setKind("sat") : setFailed(true))} />
      {kind === "sat" && <span class="pin" aria-hidden="true" />}
      {p.streetView && (
        <button class="photo-toggle" onClick={() => setKind(kind === "sv" ? "sat" : "sv")}>
          {kind === "sv" ? "Satellite" : "Street"}
        </button>
      )}
      <span class="attrib">{kind === "sv" ? "Google Street View" : "Esri, Maxar"}</span>
    </div>
  );
}

function Card({ home, intent, ledger, openLink, selected, onPick, onHover }: { home: HomeCard; intent: "buy" | "rent"; ledger: Criterion[]; openLink: (h: string) => void } & PickProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLElement>(null);
  const isSel = selected?.id === home.id;
  useEffect(() => {
    if (isSel && selected?.from === "map") ref.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [isSel, selected]);
  const byId = useMemo(() => new Map(ledger.map((c) => [c.id, c])), [ledger]);
  const units = home.units;
  const all = units ?? [home];
  const facts = [
    range(all.map((u) => u.bedrooms), (n) => `${n}`)?.concat(" bd"),
    range(all.map((u) => u.bathrooms), (n) => `${n}`)?.concat(" ba"),
    range(all.map((u) => u.squareFootage || undefined), (n) => n.toLocaleString())?.concat(" sqft"),
    home.yearBuilt && `built ${home.yearBuilt}`,
    home.offMarket && home.lastSale && `last sold ${fmtPrice(home.lastSale.price, "buy")} in ${home.lastSale.date.slice(0, 4)}`,
  ].filter(Boolean).join(" · ");
  const checked = home.receipts.filter((r) => { const c = byId.get(r.criterionId); return c && counts(c); });
  const met = checked.filter((r) => r.status === "met").length;
  const unknown = checked.filter((r) => r.status === "unknown").length;
  const unknownMust = home.nearMiss ? [] : checked.filter((r) => r.status === "unknown" && byId.get(r.criterionId)?.mode === "filter");
  const unverified = unknownMust.filter((r) => !r.unchecked).map((r) => byId.get(r.criterionId)!.label);
  const notChecked = unknownMust.filter((r) => r.unchecked).map((r) => byId.get(r.criterionId)!.label);
  return (
    <article ref={ref} class={`card${home.nearMiss ? " near" : ""}${isSel ? " selected" : ""}`}
      onMouseEnter={() => onHover(home.id)} onMouseLeave={() => onHover(null)}
      onClick={(e) => { if (!(e.target as HTMLElement).closest("button, a")) onPick(home.id); }}>
      <Photo home={home} />
      <div class="card-body">
        <header class="card-head">
          {units
            ? <div class="price">{range(units.map((u) => (u.offMarket ? u.estimate?.value : u.price)), (n) => fmtPrice(n, intent)) ?? "Price n/a"} <span class="units-badge" title="Several units in this building fit; they share one card.">{units.length} units</span></div>
            : home.offMarket
            ? <div class="price">{home.estimate ? <>Est. {fmtPrice(home.estimate.value, intent)}</> : <span class="price-none">No asking price</span>} <span class="off-badge" title="From public records: this home isn't listed for sale or rent right now.">Not on the market</span></div>
            : <div class="price">{fmtPrice(home.price, intent)}</div>}
          <div class="addr">{units ? home.building ?? home.address : home.address}{home.city ? `, ${home.city}` : ""}</div>
          <div class="facts">{facts || home.propertyType}</div>
          {!units && home.priceContext && <PriceNote x={home.priceContext} price={home.price} intent={intent} />}
        </header>
        {home.nearMiss && (
          <div class="miss-badge">Misses “{home.nearMiss.label}”{home.nearMiss.gap ? `: ${home.nearMiss.gap}` : ""}</div>
        )}
        {unverified.length > 0 && <div class="unverified-badge">Couldn't verify: {unverified.join(", ")}</div>}
        {notChecked.length > 0 && <div class="unverified-badge">Not checked yet: {notChecked.join(", ")}</div>}
        {checked.length > 0 && (
          <button class="receipt-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
            <span class="fit">{met} of {checked.length} met</span>{unknown ? ` · ${unknown} unknown` : ""} · {open ? "hide receipt" : "show receipt"}
          </button>
        )}
        {open && units && <div class="receipt-for">For {home.unit ?? "the best unit"}; location checks apply to the whole building.</div>}
        {open && (
          <ul class="receipt">
            {home.receipts.filter((r) => !byId.get(r.criterionId)?.declined).map((r) => (
              <li key={r.criterionId} class={`r-${r.status}`}>
                <span class="r-icon" aria-label={r.status}>{ICON[r.status]}</span>
                <span class="r-label">{byId.get(r.criterionId)?.label}{byId.get(r.criterionId)?.mode === "filter" ? "" : " (nice)"}</span>
                <span class="r-ev">{r.evidence}</span>
              </li>
            ))}
            {!units && home.priceContext && priceContextText(home.priceContext, intent) && (
              <li class="r-context">
                <span class="r-icon" aria-hidden="true">$</span>
                <span class="r-label">Price context</span>
                <span class="r-ev">{priceContextText(home.priceContext, intent)}. Compared with other listings in this search, not an appraisal.</span>
              </li>
            )}
          </ul>
        )}
        {units
          ? <UnitList units={units} intent={intent} openLink={openLink} />
          : <footer class="links">
              {home.links.map((l) => (
                <a key={l.href} href={l.href} onClick={(e) => { e.preventDefault(); openLink(l.href); }}>{l.label} ↗</a>
              ))}
            </footer>}
      </div>
    </article>
  );
}

function Cards({ homes, intent, ledger, bridge, expanded, ...pick }: { homes: HomeCard[]; intent: "buy" | "rent"; ledger: Criterion[]; bridge: Bridge; expanded: boolean } & PickProps) {
  const [all, setAll] = useState(false);
  // A pin picked on the map opens the full list if its card is past the first few.
  const sel = pick.selected ? homes.findIndex((h) => h.id === pick.selected!.id) : -1;
  const list = all || expanded || sel >= INLINE_CARDS ? homes : homes.slice(0, INLINE_CARDS);
  return (
    <>
      <div class="cards">{list.map((h) => <Card key={h.id} home={h} intent={intent} ledger={ledger} openLink={bridge.openLink} {...pick} />)}</div>
      {list.length < homes.length && <button class="more" onClick={() => setAll(true)}>Show all {homes.length}</button>}
    </>
  );
}

// ---------------------------------------------------------------- app

function Widget() {
  const [data, setData] = useState<SearchResult | null>(null);
  const [history, setHistory] = useState<SearchResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [refineError, setRefineError] = useState<string | null>(null);
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [mode, setMode] = useState("inline");
  const [selected, setSelected] = useState<Selection>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const pick = { selected, onPick: (id: string) => setSelected({ id, from: "card" }), onHover: setHovered };
  const bridge = useMemo(() => connectBridge<SearchResult>({ onResult: (r) => { setData(r); setHistory([]); }, onTheme: setTheme, onDisplayMode: setMode }), []);
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);

  async function rerun(ledger: Criterion[], what: string, market = data?.query.market ?? "listed") {
    if (!data) return;
    setBusy(true);
    setRefineError(null);
    try {
      const args = { area: data.query.area, intent: data.intent, criteria: ledger.map(toInput), market };
      const { data: next, text } = await bridge.callTool<SearchResult>("search_homes", args);
      if (!next || next.error) throw new Error(next?.error ?? "No result");
      setHistory((h) => [...h, data]);
      setData(next);
      setSelected(null);
      bridge.tellModel(`The user changed the search in the HomesCafe widget (${what}). Use these results for follow-up questions:\n${text}`);
    } catch (err) {
      setRefineError(err instanceof Error ? err.message : "Couldn't update the search");
    } finally {
      setBusy(false);
    }
  }

  function applyRelaxation(r: Relaxation) {
    if (!data) return;
    const next = data.ledger.map((c) => (c.id !== r.criterionId ? c
      : "mode" in r.change ? { ...c, mode: r.change.mode }
      : { ...c, check: r.change.check, label: r.change.label }));
    void rerun(next, r.label);
  }

  function undo() {
    const prev = history[history.length - 1];
    if (!prev) return;
    setHistory(history.slice(0, -1));
    setData(prev);
    bridge.tellModel(`The user undid their last change in the HomesCafe widget; the criteria are back to: ${prev.ledger.map((c) => `${c.label} (${c.mode})`).join(", ")}.`);
  }

  const pins = useMemo<Pin[]>(() => !data ? [] : [
    ...data.results.map((home) => ({ home, kind: "match" as const })),
    ...data.nearMisses.map((home) => ({ home, kind: "near" as const })),
    ...(data.query.market === "all" ? data.offMarket.map((home) => ({ home, kind: "off" as const })) : []),
  ], [data]);

  if (!data) return <div class="empty">Checking homes against your criteria…</div>;
  if (data.error) return <div class="empty error">{data.error}</div>;
  const expanded = mode === "fullscreen";
  const all = data.query.market === "all";
  const kind = data.intent === "rent" ? "rentals" : "homes for sale";
  const off = data.source.offMarket;
  const recordMust = data.ledger.filter((c) => !c.declined && c.mode === "filter" && c.check.kind === "record").map((c) => c.label);
  return (
    <div class={`wrap${busy ? " busy" : ""}`}>
      <div class="top">
        <div class="summary">
          <strong>{data.totals.confirmed.toLocaleString()}</strong> of {data.totals.inArea.toLocaleString()} {kind} in {data.areaLabel} meet every must-have
          {data.totals.unchecked > 0 && <span class="unv-count">, plus {data.totals.unchecked.toLocaleString()} not checked yet</span>}
          {data.totals.matches - data.totals.confirmed - data.totals.unchecked > 0 && <span class="unv-count">, {(data.totals.matches - data.totals.confirmed - data.totals.unchecked).toLocaleString()} we couldn't verify</span>}
          {data.totals.unchecked > 0 && recordMust.length > 0 && <div class="coverage">{recordMust.join(" and ")} {recordMust.length > 1 ? "come" : "comes"} from public records, which we look up for the homes shown here.</div>}
          <label class="market-toggle">
            <input type="checkbox" checked={all} disabled={busy}
              onChange={() => void rerun(data.ledger, all ? "showing listed homes only" : "including homes not on the market", all ? "listed" : "all")} />
            Include homes that aren't on the market
          </label>
          {data.source.truncated && <div class="coverage">Checked {data.totals.inArea.toLocaleString()} of {data.source.totalAvailable.toLocaleString()} active listings here. Narrow to a ZIP or radius for full coverage.</div>}
        </div>
        <div class="actions">
          {history.length > 0 && <button class="ghost" disabled={busy} onClick={undo}>Undo</button>}
          {bridge.canExpand() && <button class="ghost" onClick={() => bridge.expand(expanded ? "inline" : "fullscreen")}>{expanded ? "Collapse" : "Expand"}</button>}
        </div>
      </div>
      <Ledger ledger={data.ledger} busy={busy} onChange={(next) => void rerun(next, "edited criteria")} />
      {busy && <div class="status">Re-checking homes…</div>}
      {refineError && <div class="status error">{refineError}</div>}
      <Relaxations items={data.relaxations} busy={busy} onApply={applyRelaxation} />
      <div class={expanded ? "split" : "stack"}>
      {pins.length > 0 && (
        <aside class="map-col">
          <HomesMap pins={pins} anchors={data.anchors} ledger={data.ledger} intent={data.intent} theme={theme}
            selected={selected?.id ?? null} hovered={hovered} tall={expanded}
            onSelect={(id) => setSelected({ id, from: "map" })} />
        </aside>
      )}
      <div class="list-col">
      {data.results.length === 0
        ? <div class="empty">Nothing passes every must-have.{data.relaxations.length ? " Try one of the options above." : " Try turning one into a nice-to-have."}</div>
        : <Cards key={`m-${history.length}`} homes={data.results} intent={data.intent} ledger={data.ledger} bridge={bridge} expanded={expanded} {...pick} />}
      {data.nearMisses.length > 0 && (
        <section class="near-wrap">
          <h3>Almost: {data.totals.nearMisses.toLocaleString()} miss just one must-have</h3>
          <Cards key={`n-${history.length}`} homes={data.nearMisses} intent={data.intent} ledger={data.ledger} bridge={bridge} expanded={expanded} {...pick} />
        </section>
      )}
      {all && data.totals.offMarket && (
        <section class="near-wrap off-wrap">
          <h3>Not on the market: {data.totals.offMarket.confirmed.toLocaleString()} fit every must-have
            {data.totals.offMarket.matches > data.totals.offMarket.confirmed && <span class="unv-count">, {(data.totals.offMarket.matches - data.totals.offMarket.confirmed).toLocaleString()} more might</span>}
          </h3>
          <p class="section-note">
            From public records. You can't buy or rent these today, but they fit; worth watching or approaching the owner.
            {" "}Prices are automated estimates, not asking prices; homes without one can't be checked against a budget.
            {off?.truncated ? ` Checked ${off.count.toLocaleString()} of ${off.totalAvailable.toLocaleString()} homes on record here; narrow to a ZIP or a smaller radius to see them all.` : ""}
          </p>
          {data.offMarket.length > 0
            ? <Cards key={`o-${history.length}`} homes={data.offMarket} intent={data.intent} ledger={data.ledger} bridge={bridge} expanded={expanded} {...pick} />
            : <div class="empty">None of the homes on record here fit every must-have.</div>}
        </section>
      )}
      </div>
      </div>
    </div>
  );
}

render(<Widget />, document.getElementById("root")!);
