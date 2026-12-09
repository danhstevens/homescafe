import { useMemo, useState } from "preact/hooks";
import type { Comparison } from "../src/compare.ts";
import { HomesMap, type Pin } from "./map.tsx";
import { fmtPrice, ICON, Photo } from "./common.tsx";

/**
 * Homes side by side: a column per home, a row per fact. Rows the homes share are
 * dimmed, and "Only differences" hides them.
 */
export function CompareView({ c, theme, openLink, onBack }: {
  c: Comparison; theme: "light" | "dark"; openLink: (href: string) => void; onBack?: () => void;
}) {
  const [diffOnly, setDiffOnly] = useState(false);
  const [hovered, setHovered] = useState<string | null>(null);
  const pins = useMemo<Pin[]>(() => c.homes.map((home, i) => ({ home, kind: "match" as const, tag: String.fromCharCode(65 + i) })), [c]);
  if (c.error) return <div class="empty error">{c.error}</div>;
  const letter = (i: number) => String.fromCharCode(65 + i);
  const cols = c.homes.length;
  return (
    <div class="wrap cmp-wrap">
      <div class="top">
        <div class="summary"><strong>Comparing {cols} homes</strong></div>
        <div class="actions">
          <label class="market-toggle"><input type="checkbox" checked={diffOnly} onChange={() => setDiffOnly(!diffOnly)} /> Only differences</label>
          {onBack && <button class="ghost" onClick={onBack}>← Back to results</button>}
        </div>
      </div>
      <HomesMap pins={pins} anchors={c.anchors} ledger={[]} intent={c.intent} theme={theme}
        selected={null} hovered={hovered} tall={false} onSelect={() => undefined} />
      <div class="cmp-scroll">
        <table class="cmp" style={{ "--cols": cols }}>
          <thead>
            <tr>
              <th class="cmp-corner" />
              {c.homes.map((h, i) => (
                <th key={h.id} scope="col" onMouseEnter={() => setHovered(h.id)} onMouseLeave={() => setHovered(null)}>
                  <Photo home={h} />
                  <div class="cmp-head">
                    <span class="cmp-letter">{letter(i)}</span>
                    <div class="price">{h.offMarket ? (h.estimate ? `Est. ${fmtPrice(h.estimate.value, c.intent)}` : "Not listed") : fmtPrice(h.price, c.intent)}</div>
                    <div class="addr">{h.address}{h.city ? `, ${h.city}` : ""}</div>
                    <div class="cmp-links">
                      {h.links.map((l) => <a key={l.href} href={l.href} onClick={(e) => { e.preventDefault(); openLink(l.href); }}>{l.label} ↗</a>)}
                    </div>
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          {c.sections.map((s) => {
            const rows = diffOnly ? s.rows.filter((r) => r.differs) : s.rows;
            if (!rows.length) return null;
            return (
              <tbody key={s.title}>
                <tr class="cmp-section"><th colSpan={cols + 1} scope="colgroup">{s.title}</th></tr>
                {rows.map((r) => (
                  <tr key={r.label} class={r.differs ? "differs" : "same"}>
                    <th scope="row">{r.label}</th>
                    {r.cells.map((cell, i) => (
                      <td key={i} class={`${cell.best ? "best" : ""}${cell.status ? ` r-${cell.status}` : ""}`}>
                        {cell.status && <span class="r-icon" aria-label={cell.status}>{ICON[cell.status]} </span>}
                        {cell.text}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            );
          })}
        </table>
      </div>
      <p class="section-note">
        Highlighted: the lowest price, tax and HOA; the most space; the newest; the closest places. Price per sqft is compared with other listings in the same search, not an appraisal.
        {c.notes.length > 0 && <> {c.notes.join(" ")}</>}
      </p>
    </div>
  );
}
