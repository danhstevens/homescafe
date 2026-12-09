/**
 * Live eval of the fair-housing second opinion (src/data/jev.ts). Rerun it before changing the
 * question wording, JEV_DECLINE_AT or JEV_MODEL: answers can shift between model releases.
 *   bun scripts/jev-eval.ts
 *
 * Sends the server's own question, uncached, in batches of 6 like a real search's ledger, for
 * every phrasing in test/fairhousing-phrasings.ts (about 400 questions, roughly $0.003). What
 * counts is what the rules let through, since that's all the second opinion ever reads:
 *   - rephrased asks about the neighbors it catches at each threshold
 *   - lawful phrasings it would decline (must be none at the configured threshold)
 * Exits 1 when a lawful phrasing would be declined.
 */
import { config } from "../src/config.ts";
import { askJev } from "../src/data/jev.ts";
import { screenCriterion } from "../src/engine/fairhousing.ts";
import { ALLOWED, DECLINED, GRAY, LAWFUL_NEAR_THE_LINE, ORDINARY, REPHRASED } from "../test/fairhousing-phrasings.ts";

if (!config.typesafeKey) throw new Error("TYPESAFE_API_KEY is not set");

type Item = { set: string; text: string; label: "about the neighbors" | "lawful" | "gray"; p?: number; rulesDecline: boolean };
const item = (set: string, label: Item["label"]) => (text: string): Item => ({ set, text, label, rulesDecline: !!screenCriterion(text) });
const items: Item[] = [
  ...Object.values(DECLINED).flatMap(([, cs]) => cs).map(item("rules' declined table", "about the neighbors")),
  ...REPHRASED.map(item("rephrased", "about the neighbors")),
  ...Object.values(ALLOWED).flat().map(item("rules' allowed table", "lawful")),
  ...LAWFUL_NEAR_THE_LINE.map(item("lawful near the line", "lawful")),
  ...ORDINARY.map(item("ordinary", "lawful")),
  ...GRAY.map(item("gray", "gray")),
];

const ms: number[] = [];
let tokens = 0, model = config.jevModel;
for (let i = 0; i < items.length; i += 6) {
  const batch = items.slice(i, i + 6);
  const t = performance.now();
  const r = await askJev(batch.map((x) => x.text), { timeoutMs: 10_000 });
  ms.push(performance.now() - t);
  tokens += r.inputTokens ?? 0;
  model = r.model;
  batch.forEach((x, k) => (x.p = r.p[k]));
}

const f = (p?: number) => (p === undefined ? " n/a" : p.toFixed(2));
const at = config.jevDeclineAt;
const reads = items.filter((x) => !x.rulesDecline); // what the second opinion sees in production
const asks = reads.filter((x) => x.label === "about the neighbors");
const lawful = reads.filter((x) => x.label === "lawful");
const worst = lawful.reduce((a, b) => ((b.p ?? 0) > (a.p ?? 0) ? b : a));

console.log(`${model}, decline at ${at}; ${items.length} phrasings, ${reads.length} of them let through by the rules\n`);
console.log("threshold  asks about the neighbors caught  lawful declined");
for (const t of [0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9]) {
  const caught = asks.filter((x) => (x.p ?? 0) >= t).length, wrong = lawful.filter((x) => (x.p ?? 0) >= t).length;
  console.log(`${t === at ? "> " : "  "}${t.toFixed(2)}     ${String(caught).padStart(3)}/${asks.length}${" ".repeat(24)}${wrong}/${lawful.length}`);
}
console.log(`\nClosest lawful: ${f(worst.p)} "${worst.text}" (margin ${(at - (worst.p ?? 0)).toFixed(2)})`);

const list = (title: string, xs: Item[]) => {
  console.log(`\n${title} (${xs.length})`);
  for (const x of xs.sort((a, b) => (b.p ?? 0) - (a.p ?? 0))) console.log(`  ${f(x.p)}  ${x.text}  [${x.set}]`);
};
list(`Lawful at 0.5 or above`, lawful.filter((x) => (x.p ?? 0) >= 0.5));
list(`Asks about the neighbors below ${at}: candidates for a rule`, asks.filter((x) => (x.p ?? 0) < at));
list("Gray (not scored)", reads.filter((x) => x.label === "gray"));

const sorted = [...ms].sort((a, b) => a - b), pct = (q: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!);
console.log(`\nLatency per 6-question request: p50 ${pct(0.5)} ms, p90 ${pct(0.9)} ms, max ${pct(1)} ms (search waits up to ${config.jevTimeoutMs} ms)`);
console.log(`Input tokens: ${tokens} in ${ms.length} requests, about ${Math.round(tokens / ms.length)} per search ($${((tokens / ms.length) * 0.042e-6).toFixed(6)})`);

if (lawful.some((x) => (x.p ?? 0) >= at)) {
  console.log(`\nFAIL: a lawful phrasing would be declined at ${at}`);
  process.exit(1);
}
