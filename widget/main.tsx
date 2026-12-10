import { render } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { connectBridge, type Bridge } from "./bridge.ts";
import type { HomeCard, SearchResult } from "../src/search.ts";
import type { Criterion, CriterionInput } from "../src/engine/ledger.ts";
import type { Narrowing, Relaxation } from "../src/engine/relax.ts";
import { HomesMap, type Pin } from "./map.tsx";
import { fmtPrice, ICON, Photo } from "./common.tsx";
import { CompareView } from "./compare.tsx";
import type { Comparison } from "../src/compare.ts";
import { priceContextText, type PriceContext } from "../src/engine/pricing.ts";
import type { Order, Sort } from "../src/engine/order.ts";

type Selection = { id: string; from: "map" | "card" } | null;
type PickProps = { selected: Selection; onPick: (id: string) => void; onHover: (id: string | null) => void };
/** Homes ticked for a side-by-side comparison (2-4). */
type CompareProps = { picked: string[]; onToggle: (id: string) => void };
const MAX_COMPARE = 4;

const INLINE_CARDS = 6;


const counts = (c: Criterion) => !c.declined && c.check.kind !== "other";
/** A listed home with a must-have still unknown: unverified or not checked yet. */
const unsure = (home: HomeCard, ledger: Criterion[]) => !home.nearMiss && home.receipts.some((r) => {
  const c = ledger.find((x) => x.id === r.criterionId);
  return r.status === "unknown" && !!c && counts(c) && c.mode === "filter";
});

/** "$425K–$599K", "2–3 bd": a range when the values read differently. */
function range(vals: (number | undefined)[], fmt: (n: number) => string): string | undefined {
  const v = vals.filter((x): x is number => x != null);
  if (!v.length) return undefined;
  const lo = Math.min(...v), hi = Math.max(...v);
  const a = fmt(lo), b = fmt(hi);
  return a === b ? a : `${a}–${b}`; // $549,500 and $550,000 are both "$550K"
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

/** "Est. $4,310/mo payment", or "At least $3,900/mo" while property tax or an HOA fee is still to be added. */
function PaymentNote({ home, ledger }: { home: HomeCard; ledger: Criterion[] }) {
  const c = ledger.find((x) => !x.declined && x.check.kind === "payment");
  const r = c && home.receipts.find((x) => x.criterionId === c.id);
  if (r?.value == null) return null;
  const amount = `$${Math.round(r.value).toLocaleString()}/mo`;
  return <div class="price-ctx" title={r.evidence}>{r.atLeast ? `At least ${amount}, not the whole payment yet` : `Est. ${amount} payment`}</div>;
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
      <button class="chip-label" onClick={onInfo} aria-expanded={open} title="How this is checked, and options">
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
  const toggle = (id: string) => onChange(ledger.map((x) => (x.id === id ? { ...x, mode: x.mode === "filter" ? "preference" : "filter" } : x)));
  const remove = (id: string) => onChange(ledger.filter((x) => x.id !== id));
  return (
    <div class="ledger-wrap">
      <div class="ledger" aria-label="Your criteria">
        {ledger.map((c) => (
          <Chip key={c.id} c={c} busy={busy} open={info === c.id}
            onInfo={() => setInfo(info === c.id ? null : c.id)}
            onToggle={() => toggle(c.id)}
            onRemove={() => remove(c.id)} />
        ))}
      </div>
      {shown && (
        <div class="chip-info">
          <strong>{shown.label}</strong> · {TIER_TEXT[shown.tier]}{shown.proxy ? ` (proxy: ${shown.proxy})` : ""}
          {shown.method && <div>{shown.method}</div>}
          {shown.note && <div class="chip-note">{shown.note}</div>}
          {/* The MUST/NICE word toggles too, but nothing says so on a touch screen: say it here. */}
          <div class="chip-actions">
            {!shown.declined && (
              <button class="ghost" disabled={busy} onClick={() => toggle(shown.id)}>
                {shown.mode === "filter" ? "Make it a nice-to-have" : "Make it a must-have"}
              </button>
            )}
            <button class="ghost" disabled={busy} onClick={() => { setInfo(null); remove(shown.id); }}>Remove</button>
          </div>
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
          {r.label} {(r.adds > 0 || !r.unverified) && <span class="relax-n">+{r.adds.toLocaleString()}{r.atLeast ? "+" : ""}</span>}
          {r.unverified ? <span class="relax-u" title="Would fit if their other must-haves check out (not looked up yet)">+{r.unverified.toLocaleString()} unverified</span> : null}
        </button>
      ))}
    </div>
  );
}

/** The mirror of Relaxations, shown instead when plenty of homes fit: nice-to-haves that would shorten the list. */
function Narrowings({ items, busy, onApply }: { items: Narrowing[]; busy: boolean; onApply: (n: Narrowing) => void }) {
  if (!items.length) return null;
  return (
    <div class="relax">
      <span class="relax-title">What would narrow this down</span>
      {items.map((n) => (
        <button key={n.criterionId} class="relax-btn" disabled={busy} onClick={() => onApply(n)}
          title={`${n.keeps.toLocaleString()} of the ${n.of.toLocaleString()} homes that meet every must-have also meet this one`}>
          {n.label} <span class="narrow-n">{n.keeps.toLocaleString()} fit</span>
        </button>
      ))}
    </div>
  );
}

const SORT_TEXT: [Exclude<Sort, "closest">, string][] = [
  ["fit", "Best fit"], ["price_low", "Price: low to high"], ["price_high", "Price: high to low"], ["newest", "Newest listed"], ["largest", "Largest"],
];
const CLOSEST = "closest:";

/** Order of the list. "Closest" offers each commute, distance and place criterion, since each is a different answer. */
function SortControl({ sort, ledger, busy, onChange }: { sort: Order; ledger: Criterion[]; busy: boolean; onChange: (sort: Sort, criterionId?: string) => void }) {
  const measured = ledger.filter((c) => counts(c) && (c.check.kind === "commute" || c.check.kind === "distance" || c.check.kind === "near"));
  return (
    <label class="sort">
      Sort
      <select disabled={busy} value={sort.sort === "closest" ? `${CLOSEST}${sort.criterionId}` : sort.sort}
        onChange={(e) => {
          const v = e.currentTarget.value;
          if (v.startsWith(CLOSEST)) onChange("closest", v.slice(CLOSEST.length)); else onChange(v as Sort);
        }}>
        {SORT_TEXT.map(([k, text]) => <option key={k} value={k}>{text}</option>)}
        {measured.map((c) => <option key={c.id} value={`${CLOSEST}${c.id}`}>Closest: {c.label}</option>)}
      </select>
    </label>
  );
}

// ---------------------------------------------------------------- cards


function Card({ home, intent, ledger, openLink, selected, onPick, onHover, picked, onToggle }: { home: HomeCard; intent: "buy" | "rent"; ledger: Criterion[]; openLink: (h: string) => void } & PickProps & CompareProps) {
  const ticked = picked.includes(home.id);
  const full = !ticked && picked.length >= MAX_COMPARE;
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
      <button class={`cmp-toggle${ticked ? " on" : ""}`} disabled={full} aria-pressed={ticked}
        title={full ? `Compare up to ${MAX_COMPARE} homes` : ticked ? "Remove from comparison" : "Add to comparison"}
        onClick={() => onToggle(home.id)}>{ticked ? "✓ Comparing" : "+ Compare"}</button>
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
          {!units && <PaymentNote home={home} ledger={ledger} />}
        </header>
        {home.nearMiss && (
          <div class="miss-badge">Misses “{home.nearMiss.label}”{home.nearMiss.gap ? `: ${home.nearMiss.gap}` : ""}</div>
        )}
        {unverified.length > 0 && <div class="unverified-badge">Couldn't verify: {unverified.join(", ")}</div>}
        {notChecked.length > 0 && <div class="unverified-badge">Not checked yet: {notChecked.join(", ")}</div>}
        {checked.length > 0 && (
          <button class="receipt-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
            <span class="fit">{met} of {checked.length} met</span>{unknown ? ` · ${unknown} unknown` : ""} · <span class="rt-link">{open ? "hide receipt" : "show receipt"}</span>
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

function Cards({ homes, intent, ledger, bridge, expanded, ...pick }: { homes: HomeCard[]; intent: "buy" | "rent"; ledger: Criterion[]; bridge: Bridge; expanded: boolean } & PickProps & CompareProps) {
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
  const [cmp, setCmp] = useState<Comparison | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [history, setHistory] = useState<SearchResult[]>([]);
  const [busyText, setBusyText] = useState<string | null>(null);
  const busy = busyText != null;
  const setBusy = (on: boolean, text = "Re-checking homes…") => setBusyText(on ? text : null);
  const [refineError, setRefineError] = useState<string | null>(null);
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [mode, setMode] = useState("inline");
  const [selected, setSelected] = useState<Selection>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const onToggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length < MAX_COMPARE ? [...p, id] : p));
  const pick = { selected, onPick: (id: string) => setSelected({ id, from: "card" }), onHover: setHovered, picked, onToggle };
  const bridge = useMemo(() => connectBridge<SearchResult | Comparison>({
    // compare_homes called by the model renders the comparison on its own; search results replace everything.
    onResult: (r) => { if (r.view === "compare") setCmp(r); else { setData(r); setCmp(null); setPicked([]); setHistory([]); } },
    onTheme: setTheme, onDisplayMode: setMode,
  }), []);
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  // Inline, the host sizes the frame to the content, but ChatGPT's frame comes out a few
  // pixels short and shows a scrollbar for them. Only fullscreen (a fixed height) scrolls,
  // and so does the page itself outside a host (/dev/preview).
  useEffect(() => { document.documentElement.classList.toggle("inline", mode === "inline" && window.parent !== window); }, [mode]);

  async function rerun(ledger: Criterion[], what: string, change: { market?: "listed" | "all"; order?: Order } = {}) {
    if (!data) return;
    setBusy(true);
    setRefineError(null);
    try {
      const by = change.order ?? data.sort ?? { sort: "fit" };
      const args = {
        area: data.query.area, intent: data.intent, criteria: ledger.map(toInput),
        market: change.market ?? data.query.market ?? "listed", sort: by.sort, sortCriterion: by.criterionId,
      };
      const { data: next, text } = await bridge.callTool<SearchResult>("search_homes", args);
      if (!next || next.error) throw new Error(next?.error ?? "No result");
      setHistory((h) => [...h, data]);
      setData(next);
      setSelected(null);
      setPicked([]);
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

  function applyNarrowing(n: Narrowing) {
    if (!data) return;
    void rerun(data.ledger.map((c) => (c.id === n.criterionId ? { ...c, mode: "filter" as const } : c)), n.label);
  }

  async function compare() {
    if (!data || picked.length < 2) return;
    setBusy(true, "Lining the homes up side by side…");
    setRefineError(null);
    try {
      const { data: c, text } = await bridge.callTool<Comparison>("compare_homes", { ids: picked, intent: data.intent });
      if (!c || c.error) throw new Error(c?.error ?? "No result");
      setCmp(c);
      bridge.tellModel(`The user is comparing ${c.homes.length} homes side by side in the HomesCafe widget. Use this for follow-up questions:\n${text}`);
    } catch (err) {
      setRefineError(err instanceof Error ? err.message : "Couldn't compare these homes");
    } finally {
      setBusy(false);
    }
  }

  function undo() {
    const prev = history[history.length - 1];
    if (!prev) return;
    setHistory(history.slice(0, -1));
    setData(prev);
    bridge.tellModel(`The user undid their last change in the HomesCafe widget; the criteria are back to: ${prev.ledger.map((c) => `${c.label} (${c.mode})`).join(", ")}.`);
  }

  const pins = useMemo<Pin[]>(() => !data ? [] : [
    // A home whose must-have couldn't be checked isn't shown as a fit (unknown is never a pass).
    ...data.results.map((home) => ({ home, kind: unsure(home, data.ledger) ? "unsure" as const : "match" as const })),
    ...data.nearMisses.map((home) => ({ home, kind: "near" as const })),
    ...(data.query.market === "all" ? data.offMarket.map((home) => ({ home, kind: "off" as const })) : []),
  ], [data]);

  if (cmp) return <CompareView c={cmp} theme={theme} openLink={bridge.openLink} onBack={data ? () => setCmp(null) : undefined} />;
  if (!data) return <div class="empty">Checking homes against your criteria…</div>;
  if (data.error) return <div class="empty error">{data.error}</div>;
  const expanded = mode === "fullscreen";
  const all = data.query.market === "all";
  const kind = data.intent === "rent" ? "rentals" : "homes for sale";
  const off = data.source.offMarket;
  // None of the records the provider could return lie inside the area: "couldn't see", not "none fit".
  const unreached = !!off && off.truncated && off.count === 0 && (off.fetched ?? 0) > 0;
  const hasMust = data.ledger.some((c) => !c.declined && c.mode === "filter");
  const recordMust = data.ledger.filter((c) => !c.declined && c.mode === "filter" && (c.check.kind === "record" || c.check.kind === "payment"))
    .map((c) => (c.check.kind === "payment" ? `Property tax for “${c.label}”` : c.label));
  return (
    <div class={`wrap${busy ? " busy" : ""}`}>
      <div class="top">
        <div class="summary">
          {hasMust
            ? <><strong>{data.totals.confirmed.toLocaleString()}</strong> of {data.totals.inArea.toLocaleString()} {kind} {data.areaLabel} meet every must-have</>
            : <><strong>{data.totals.inArea.toLocaleString()}</strong> {kind} {data.areaLabel}{data.ledger.some((c) => !c.declined) ? ", ranked by your nice-to-haves" : ""}</>}
          {data.totals.unchecked > 0 && <span class="unv-count">, plus {data.totals.unchecked.toLocaleString()} not checked yet</span>}
          {data.totals.matches - data.totals.confirmed - data.totals.unchecked > 0 && <span class="unv-count">, {(data.totals.matches - data.totals.confirmed - data.totals.unchecked).toLocaleString()} we couldn't verify</span>}
          {data.totals.unchecked > 0 && recordMust.length > 0 && <div class="coverage">{recordMust.join(" and ")} {recordMust.length > 1 ? "come" : "comes"} from public records, which we look up for the homes shown here.</div>}
          <label class="market-toggle">
            <input type="checkbox" checked={all} disabled={busy}
              onChange={() => void rerun(data.ledger, all ? "showing listed homes only" : "including homes not on the market", { market: all ? "listed" : "all" })} />
            Include homes that aren't on the market
          </label>
          {data.area?.note && <div class="coverage">{data.area.note}</div>}
          {data.source.truncated && (data.source.fetchedAround != null
            ? <div class="coverage">Only {data.source.fetchedAround.toLocaleString()} of the {data.source.totalAvailable.toLocaleString()} active listings around this place could be fetched, so some homes here may be missing. A ZIP or a smaller place gives full coverage.</div>
            : <div class="coverage">Checked {data.totals.inArea.toLocaleString()} of {data.source.totalAvailable.toLocaleString()} active listings here. Narrow to a ZIP or radius for full coverage.</div>)}
        </div>
        <div class="actions">
          {history.length > 0 && <button class="ghost" disabled={busy} onClick={undo}>Undo</button>}
          {bridge.canExpand() && <button class="ghost" onClick={() => bridge.expand(expanded ? "inline" : "fullscreen")}>{expanded ? "Collapse" : "Expand"}</button>}
        </div>
      </div>
      <Ledger ledger={data.ledger} busy={busy} onChange={(next) => void rerun(next, "edited criteria")} />
      {busy && <div class="status">{busyText}</div>}
      {refineError && <div class="status error">{refineError}</div>}
      <Relaxations items={data.relaxations} busy={busy} onApply={applyRelaxation} />
      <Narrowings items={data.narrowings ?? []} busy={busy} onApply={applyNarrowing} />
      <div class={expanded ? "split" : "stack"}>
      {pins.length > 0 && (
        <aside class="map-col">
          <HomesMap pins={pins} anchors={data.anchors} area={data.area} ledger={data.ledger} intent={data.intent} theme={theme}
            selected={selected?.id ?? null} hovered={hovered} tall={expanded}
            onSelect={(id) => setSelected({ id, from: "map" })} />
        </aside>
      )}
      <div class="list-col">
      {data.results.length > 1 && (
        <SortControl sort={data.sort ?? { sort: "fit" }} ledger={data.ledger} busy={busy}
          onChange={(sort, criterionId) => void rerun(data.ledger, `sorted by ${sort === "closest" ? `closest for "${data.ledger.find((c) => c.id === criterionId)?.label}"` : SORT_TEXT.find(([k]) => k === sort)?.[1]}`, { order: { sort, criterionId } })} />
      )}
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
          {unreached
            ? <h3>Not on the market: too many homes on record to check here</h3>
            : <h3>Not on the market: {data.totals.offMarket.confirmed.toLocaleString()} fit every must-have
              {data.totals.offMarket.matches > data.totals.offMarket.confirmed && <span class="unv-count">, {(data.totals.offMarket.matches - data.totals.offMarket.confirmed).toLocaleString()} more might</span>}
            </h3>}
          <p class="section-note">
            From public records. You can't buy or rent these today, but they fit; worth watching or approaching the owner.
            {" "}Prices are automated estimates, not asking prices; homes without one can't be checked against a budget.
            {unreached
              ? ` There are ${off!.totalAvailable.toLocaleString()} homes on record around this area, more than can be fetched, and none of the ones that could be are inside it. Ask for homes not on the market in one ZIP or within half a mile of a street you like.`
              : off?.truncated ? (data.source.fetchedAround != null
              ? ` Only part of the ${off.totalAvailable.toLocaleString()} homes on record around this place could be fetched; a ZIP or a smaller place shows them all.`
              : ` Checked ${off.count.toLocaleString()} of ${off.totalAvailable.toLocaleString()} homes on record here; narrow to a ZIP or a smaller radius to see them all.`) : ""}
          </p>
          {data.offMarket.length > 0
            ? <Cards key={`o-${history.length}`} homes={data.offMarket} intent={data.intent} ledger={data.ledger} bridge={bridge} expanded={expanded} {...pick} />
            : !unreached && <div class="empty">None of the homes on record here fit every must-have.</div>}
        </section>
      )}
      </div>
      </div>
      {picked.length > 0 && (
        <div class="cmp-bar" role="region" aria-label="Comparison">
          <span>{picked.length} of {MAX_COMPARE} picked{picked.length < 2 ? "; pick one more" : ""}</span>
          <button class="ghost" onClick={() => setPicked([])}>Clear</button>
          <button class="primary" disabled={picked.length < 2 || busy} onClick={() => void compare()}>Compare {picked.length > 1 ? picked.length : ""} side by side</button>
        </div>
      )}
    </div>
  );
}

render(<Widget />, document.getElementById("root")!);
