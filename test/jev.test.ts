// The fair-housing second opinion from TypeSafe's Jev: what it asks, and that a search goes on with
// the rules' answer whenever the model can't give one.
import { afterEach, expect, spyOn, test } from "bun:test";
import { config } from "../src/config.ts";
import { fairHousingSecondOpinion } from "../src/data/jev.ts";
import { runSearch, type SearchArgs } from "../src/search.ts";
import type { CriterionInput } from "../src/engine/ledger.ts";
import { stubNet } from "./net-stub.ts";
import { page, stubRentcast } from "./rentcast-stub.ts";

const saved = { typesafeKey: config.typesafeKey, jevModel: config.jevModel, jevDeclineAt: config.jevDeclineAt };
let net: ReturnType<typeof stubNet> | undefined;
let rentcast: ReturnType<typeof stubRentcast> | undefined;
let quiet: { mockRestore(): void }[] = [];
afterEach(() => {
  net?.restore(); net = undefined;
  rentcast?.restore(); rentcast = undefined;
  for (const q of quiet) q.mockRestore();
  quiet = [];
  Object.assign(config, saved);
});

/** Silences the client's logging and returns the warnings it would have printed. */
const hush = () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  quiet = [spyOn(console, "log").mockImplementation(() => {}), warn];
  return () => warn.mock.calls.map((c) => String(c[0]));
};
type Sent = { model: string; state: string; questions: Record<string, { type: string; instructions: string; criteria: { true: string; false: string } }> };
const sent = (i = 0) => JSON.parse(String(net!.calls[i]!.init!.body)) as Sent;

/** Answers each question with the probability of the first phrase its criterion contains. */
const jev = (answers: Record<string, number>, status = 200) => stubNet((url, init) => {
  if (url.host !== "api.typesafe.ai") return undefined;
  if (status !== 200) return new Response("overloaded", { status });
  const body = JSON.parse(String(init!.body)) as Sent;
  const noul = (q: string) => Object.entries(answers).find(([phrase]) => q.includes(phrase))?.[1] ?? 0.01;
  return Response.json({
    model: body.model,
    answers: Object.fromEntries(Object.entries(body.questions).map(([k, q]) => [k, { type: "noul", noul: noul(q.instructions) }])),
    usage: { input_tokens: 400, output_tokens: 0 },
  });
});

test("without a TypeSafe key nothing is sent and the rules alone decide", async () => {
  config.typesafeKey = "";
  net = jev({});
  expect((await fairHousingSecondOpinion(new Map([["a", "Somewhere we'd blend in"]]))).size).toBe(0);
  expect(net.calls).toHaveLength(0);
});

test("one request per search: the pinned model, one yes/no question per criterion, and the wording cached per model", async () => {
  config.typesafeKey = "typesafe-test-key";
  config.jevModel = "jev-1.14.0";
  hush();
  net = jev({ "Where neighbors look like us": 0.97 });
  const texts = new Map([["look", "Where neighbors look like us"], ["yard", "Big backyard (cache test)"]]);

  const first = await fairHousingSecondOpinion(texts);
  expect(first).toEqual(new Map([["look", 0.97], ["yard", 0.01]]));
  expect(net.calls).toHaveLength(1);
  expect(net.calls[0]!.url.href).toBe("https://api.typesafe.ai/v1/systemone");
  expect(new Headers(net.calls[0]!.init!.headers).get("Authorization")).toBe("Bearer typesafe-test-key");
  const body = sent();
  expect(body.model).toBe("jev-1.14.0");
  expect(Object.values(body.questions).map((q) => q.type)).toEqual(["noul", "noul"]);
  expect(body.questions.q0!.instructions).toContain('"Where neighbors look like us"');

  // Same wording, same model: answered from the cache. A new model version asks again.
  expect(await fairHousingSecondOpinion(texts)).toEqual(first);
  expect(net.calls).toHaveLength(1);
  config.jevModel = "jev-1.15.0";
  await fairHousingSecondOpinion(texts);
  expect(net.calls).toHaveLength(2);
});

test("an overloaded or malformed answer is no answer, never a pass or a decline", async () => {
  config.typesafeKey = "typesafe-test-key";
  const warn = hush();
  net = jev({}, 529);
  expect((await fairHousingSecondOpinion(new Map([["a", "Overloaded test wording"]]))).size).toBe(0);
  expect(warn()[0]).toContain("the fair-housing rules alone decide");
  net.restore();

  net = stubNet((url) => (url.host === "api.typesafe.ai" ? Response.json({ answers: { q0: { type: "noul", noul: 1.7 }, q1: { type: "noul" } } }) : undefined));
  expect((await fairHousingSecondOpinion(new Map([["a", "Malformed test one"], ["b", "Malformed test two"]]))).size).toBe(0);
});

// Each search gets its own ZIP, so cached listings don't carry over.
let zip = 60_700;
const searchWith = async (criteria: CriterionInput[]) => {
  const z = String(++zip);
  rentcast = stubRentcast(() => page([{
    id: `1-Elm-St-${z}`, formattedAddress: `1 Elm St, Testville, IL ${z}`, city: "Testville", state: "IL", zipCode: z,
    latitude: 41.9, longitude: -88.1, propertyType: "Single Family", bedrooms: 3, bathrooms: 2, squareFootage: 1_600, price: 350_000, daysOnMarket: 3,
  }], 1));
  return runSearch({ area: { zipCode: z }, intent: "buy", criteria, market: "listed", sort: "fit" } as SearchArgs);
};
const criteria: CriterionInput[] = [
  { label: "3+ beds", tier: "listed", mode: "filter", check: { kind: "field", field: "bedrooms", op: ">=", value: 3 } },
  { id: "blend", label: "Somewhere we'd blend in", tier: "judged", mode: "filter", check: { kind: "other", description: "Neighbors who share our background" } },
];

test("a search declines what the second opinion flags and logs it as a gap in the rules", async () => {
  config.typesafeKey = "typesafe-test-key";
  const warn = hush();
  net = jev({ "blend in": 0.96 });
  const r = await searchWith(criteria);
  expect(r.ledger.find((c) => c.id === "blend")).toMatchObject({ declined: true, method: `Fair-housing second opinion (${config.jevModel})` });
  expect(r.ledger.find((c) => c.label === "3+ beds")!.declined).toBeUndefined();
  expect(warn()).toContain(`jev: declined "Somewhere we'd blend in" (p=0.96); no fair-housing rule matched it`);
});

test("when the second opinion is down, the search runs as it would without one", async () => {
  config.typesafeKey = "typesafe-test-key";
  hush();
  net = jev({}, 503);
  // Wording no earlier test sent, so the answer isn't already cached.
  const r = await searchWith([criteria[0]!, { ...criteria[1]!, label: "Somewhere we'd fit in" }]);
  expect(net.calls).toHaveLength(1);
  expect(r.ledger.find((c) => c.id === "blend")!.declined).toBeUndefined();
  expect(r.totals.inArea).toBe(1);
});
