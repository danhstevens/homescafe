import { config } from "../config.ts";
import { cacheGet, cachePut, DAY } from "../cache.ts";
import { SECOND_OPINION } from "../engine/fairhousing.ts";
import { fetchJson } from "./http.ts";

/**
 * TypeSafe's Jev model as the fair-housing second opinion (see `SECOND_OPINION` in
 * src/engine/fairhousing.ts). One request per search, with one yes/no question per criterion
 * the rules let through. Answers are cached per model version and text, so the same wording
 * gets the same answer.
 */
const ENDPOINT = "https://api.typesafe.ai/v1/systemone";
const NS = "jev-fairhousing";
const TTL = 30 * DAY;

type Reply = { model?: string; answers?: Record<string, { type?: string; noul?: unknown }>; usage?: { input_tokens?: number } };

const key = (text: string) => `${config.jevModel}|${text}`;

/** One request: the probability for each text, in order (undefined where the answer is malformed). Throws on failure. Also used by scripts/jev-eval.ts. */
export async function askJev(texts: string[], opts: { timeoutMs?: number } = {}): Promise<{ model: string; inputTokens?: number; p: (number | undefined)[] }> {
  const questions = Object.fromEntries(texts.map((text, i) => [
    `q${i}`, { type: "noul", instructions: SECOND_OPINION.instructions(text), criteria: SECOND_OPINION.criteria },
  ]));
  const reply = await fetchJson<Reply>("TypeSafe", ENDPOINT, {
    method: "POST",
    headers: { Authorization: `Bearer ${config.typesafeKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: config.jevModel, state: SECOND_OPINION.state, questions }),
    timeoutMs: opts.timeoutMs ?? config.jevTimeoutMs,
  });
  return {
    model: reply.model ?? config.jevModel,
    inputTokens: reply.usage?.input_tokens,
    p: texts.map((_, i) => {
      const p = reply.answers?.[`q${i}`]?.noul;
      return typeof p === "number" && Number.isFinite(p) && p >= 0 && p <= 1 ? p : undefined;
    }),
  };
}

/**
 * For each text, by the caller's key, the probability that it asks about who lives in an area.
 * A key with no answer is unknown: no API key, the call failed or timed out, or the answer was
 * malformed. Never throws; on any failure the rules alone decide.
 */
export async function fairHousingSecondOpinion(texts: Map<string, string>): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!config.typesafeKey || !texts.size) return out;

  const ask: [id: string, text: string][] = [];
  for (const [id, text] of texts) {
    const hit = cacheGet<number>(NS, key(text));
    if (hit) out.set(id, hit.value);
    else ask.push([id, text]);
  }
  if (!ask.length) return out;

  try {
    const reply = await askJev(ask.map(([, text]) => text));
    ask.forEach(([id, text], i) => {
      const p = reply.p[i];
      if (p === undefined) return;
      out.set(id, p);
      cachePut(NS, key(text), p, TTL);
    });
    console.log(`jev ${reply.model}: ${ask.length} question(s), ${reply.inputTokens ?? "?"} input tokens`);
  } catch (err) {
    console.warn(`jev: no second opinion, the fair-housing rules alone decide (${(err as Error).message})`);
  }
  return out;
}
