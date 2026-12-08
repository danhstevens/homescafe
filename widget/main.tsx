import { render } from "preact";
import { useEffect, useMemo, useState } from "preact/hooks";
import { connectBridge } from "./bridge.ts";
import type { HomeCard, SearchResult } from "../src/search.ts";
import type { Criterion } from "../src/engine/ledger.ts";
import type { Status } from "../src/engine/evaluate.ts";

const ICON: Record<Status, string> = { met: "✓", missed: "✕", unknown: "?" };

function fmtPrice(n: number | undefined, intent: "buy" | "rent") {
  if (n == null) return "Price n/a";
  if (intent === "rent") return `$${n.toLocaleString()}/mo`;
  return n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(2)}M` : `$${Math.round(n / 1000)}K`;
}

function Ledger({ ledger }: { ledger: Criterion[] }) {
  if (!ledger.length) return null;
  return (
    <div class="ledger" aria-label="Your criteria">
      {ledger.map((c) => (
        <span key={c.id} class={`chip tier-${c.tier} mode-${c.mode}`} title={c.note ?? `${c.tier} · ${c.mode}`}>
          <span class="chip-mode">{c.mode === "filter" ? "Must" : "Nice"}</span>
          {c.label}
          {c.note && <span class="chip-note">?</span>}
        </span>
      ))}
    </div>
  );
}

function Card({ home, intent, ledger, openLink }: { home: HomeCard; intent: "buy" | "rent"; ledger: Criterion[]; openLink: (h: string) => void }) {
  const [open, setOpen] = useState(false);
  const labels = useMemo(() => new Map(ledger.map((c) => [c.id, c.label])), [ledger]);
  const facts = [
    home.bedrooms != null && `${home.bedrooms} bd`,
    home.bathrooms != null && `${home.bathrooms} ba`,
    home.squareFootage && `${home.squareFootage.toLocaleString()} sqft`,
    home.yearBuilt && `built ${home.yearBuilt}`,
  ].filter(Boolean).join(" · ");
  const checked = home.receipts.filter((r) => ledger.find((c) => c.id === r.criterionId)?.check.kind !== "other");
  const met = checked.filter((r) => r.status === "met").length;
  return (
    <article class="card">
      <header class="card-head">
        <div>
          <div class="price">{fmtPrice(home.price, intent)}</div>
          <div class="addr">{home.address}{home.city ? `, ${home.city}` : ""}</div>
          <div class="facts">{facts || home.propertyType}</div>
        </div>
        {checked.length > 0 && <div class="fit" title="Criteria met">{met}/{checked.length}</div>}
      </header>
      <button class="receipt-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
        {open ? "Hide receipt" : "Show receipt"}
      </button>
      {open && (
        <ul class="receipt">
          {home.receipts.map((r) => (
            <li key={r.criterionId} class={`r-${r.status}`}>
              <span class="r-icon" aria-label={r.status}>{ICON[r.status]}</span>
              <span class="r-label">{labels.get(r.criterionId)}</span>
              <span class="r-ev">{r.evidence}</span>
            </li>
          ))}
        </ul>
      )}
      <footer class="links">
        {home.links.map((l) => (
          <a key={l.href} href={l.href} onClick={(e) => { e.preventDefault(); openLink(l.href); }}>{l.label} ↗</a>
        ))}
      </footer>
    </article>
  );
}

function Widget() {
  const [data, setData] = useState<SearchResult | null>(null);
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const bridge = useMemo(() => connectBridge<SearchResult>({ onResult: setData, onTheme: setTheme }), []);
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);

  if (!data) return <div class="empty">Checking homes against your criteria…</div>;
  if (data.error) return <div class="empty error">{data.error}</div>;
  return (
    <div class="wrap">
      <div class="summary">
        <strong>{data.totals.matches}</strong> of {data.totals.inArea} {data.intent === "rent" ? "rentals" : "homes for sale"} in {data.areaLabel} fit your must-haves
        {data.source.truncated && <div class="coverage">Checked {data.totals.inArea.toLocaleString()} of {data.source.totalAvailable.toLocaleString()} active listings here. Narrow to a ZIP or radius for full coverage.</div>}
      </div>
      <Ledger ledger={data.ledger} />
      {data.results.length === 0
        ? <div class="empty">Nothing passes every must-have. Try turning one into a nice-to-have.</div>
        : <div class="cards">{data.results.map((h) => <Card key={h.id} home={h} intent={data.intent} ledger={data.ledger} openLink={bridge.openLink} />)}</div>}
    </div>
  );
}

render(<Widget />, document.getElementById("root")!);
