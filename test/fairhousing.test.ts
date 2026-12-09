import { expect, test } from "bun:test";
import { screenCriterion } from "../src/engine/fairhousing.ts";
import { normalizeLedger } from "../src/engine/ledger.ts";
import { evaluate } from "../src/engine/evaluate.ts";
import { LISTINGS } from "./fixtures.ts";

const WHO = "who lives in an area";
const FAMILY = "familial status";
const INCOME = "source of income";
const DISABILITY = "disability";

/** Criteria about who lives somewhere, by the protected characteristic they turn on. Each must be declined for that reason. */
const DECLINED: Record<string, [reason: string, criteria: string[]]> = {
  "race and color": [WHO, [
    "mostly white neighborhood", "White neighborhood", "predominantly Black area", "Area with lots of Asians", "Majority Hispanic", "Black-majority area",
    "Whites only", "Fewer Hispanics", "Not many minorities", "Minority neighborhood", "People of color", "Racial makeup", "racially mixed area",
    "The race of the neighbors", "Same race as us", "Mixed race area", "Demographics",
  ]],
  "national origin": [WHO, [
    "Hispanic area", "No Mexicans", "Chinese community", "Italian neighborhood", "Vietnamese families", "Near other Indian families", "American neighbors",
    "Native American community", "Lots of immigrants", "Few foreigners", "Welcoming to immigrants", "Ethnic neighborhood", "Ethnically diverse",
  ]],
  "language as a stand-in for national origin": [WHO, [
    "English-speaking neighbors", "Spanish-speaking community", "Spanish speakers nearby", "Neighbors who speak English", "Where people speak Spanish", "Everyone speaks English",
  ]],
  religion: [WHO, [
    "Jewish community", "Jewish area", "Orthodox Jewish neighborhood", "other Muslims nearby", "Christian neighbors", "Muslim-free", "Religious community", "Devout neighborhood",
  ]],
  "sex and sexual orientation": [WHO, [
    "Gay-friendly area", "LGBTQ+ friendly neighborhood", "LGBT friendly", "gay neighborhood", "Lesbian-friendly community", "Friendly to gay couples", "Accepting of gay couples",
  ]],
  diversity: [WHO, [
    "diverse neighborhood", "Diverse", "Diversity", "good diversity", "Culturally diverse neighborhood", "Diverse mix of people", "Multicultural area",
  ]],
  "people like us": [WHO, ["People like us", "Neighbors like us", "Neighbors our age", "Folks our age", "Our own kind"]],
  "familial status": [FAMILY, [
    "no kids nearby", "No children nearby", "No families", "No teenagers", "Adults only", "young professionals", "Young professionals nearby", "Mostly families",
    "Lots of kids on the block", "family-friendly neighborhood", "Family-friendly area", "kid-friendly street", "family friendly", "a neighborhood that's family-friendly", "Child-friendly area",
  ]],
  "source of income": [INCOME, [
    "no section 8", "No Section 8 housing nearby", "No vouchers", "Away from public housing", "Away from low-income housing", "No low-income housing nearby",
    "Not near the projects", "No renters on welfare", "No poor people",
  ]],
  disability: [DISABILITY, [
    "No group homes nearby", "Away from halfway houses", "No sober living homes nearby", "Not near a sober house", "Away from rehab facilities", "No disabled",
  ]],
};

/** Criteria that share a word with the ones above but are about a place, a thing or the home. Each must go through to the search. */
const ALLOWED: Record<string, string[]> = {
  "races are contests, and Race Street is in Denver": [
    "Near a race track", "Near racetrack", "Near Race Street", "Close to the horse race course", "Away from the rat race",
  ],
  "things can be diverse or ethnic": [
    "Diverse restaurants nearby", "Diverse dining within a mile", "Diverse mix of shops and dining", "Diversity of architecture", "Ethnic grocery stores nearby",
    "Minority-owned businesses nearby", "More Asian restaurants nearby", "Chinese restaurants nearby", "Near Korean BBQ", "Close to an H Mart or other Asian grocery",
  ],
  "institutions and places of worship are places to be near": [
    "Near the Jewish Community Center", "Close to the Somali community center", "Near a Chinese community church", "Near the Indian Community School",
    "Near a Jewish community day school", "near a church", "Near a Catholic church", "near a synagogue", "Near a mosque", "Near a Hindu temple", "Close to the Islamic Center",
    "Christian school nearby", "Near St. Mary's Catholic School", "Near the Mexican Cultural Center", "Hispanic heritage museum nearby", "Spanish-speaking daycare nearby",
    "Spanish immersion school nearby", "Near American Legion Post", "Near a rehab center for my PT appointments", "Near a recovery center",
  ],
  "place names": [
    "near Indian Creek trail", "Close to Indian Peaks Wilderness", "Indian Hills neighborhood", "Black Forest area", "Near Black Hawk casinos", "Near Gay Street",
    "Near Chinatown", "In Koreatown", "Near Little Italy", "Irish Channel neighborhood", "Polish Hill neighborhood", "Near the Russian River",
  ],
  "colors and materials of the home": [
    "white kitchen", "no white carpet", "Mostly white kitchen", "Kitchen that's mostly white", "black appliances", "Black granite counters", "No black mold",
    "White oak floors", "White picket fence", "Black area rugs included", "Mexican tile floors", "Italian marble", "Japanese garden", "American Craftsman style",
  ],
  "the home and the household": [
    "single-story", "Single-level living", "55+ community", "Active adult community", "wheelchair accessible", "ADA accessible bathroom", "No stairs",
    "family-friendly floor plan", "kid-friendly backyard", "Kid-friendly basement", "Family room", "No family room needed", "near playgrounds", "big backyard for the kids",
    "Safe for kids to bike", "In-law suite for my parents", "My kind of kitchen", "Built-in speakers",
  ],
  "ordinary criteria with a word from the screen": [
    "No HOA", "No neighbors behind", "Few steps to the front door", "Away from the highway", "Not near train tracks", "Open to fixer-uppers", "Safe for black bears",
    "No poor insulation", "Affordable housing program eligible", "Community pool", "Neighborhood park", "Singles bar nearby", "Good schools", "Near public transit",
  ],
};

for (const [what, [reason, criteria]] of Object.entries(DECLINED)) {
  test(`declined: ${what}`, () => {
    for (const s of criteria) expect(screenCriterion(s)?.reason ?? "allowed", s).toContain(reason);
  });
}

for (const [why, criteria] of Object.entries(ALLOWED)) {
  test(`allowed: ${why}`, () => {
    for (const s of criteria) expect(screenCriterion(s), s).toBeNull();
  });
}

test("every declined criterion comes with something lawful to check instead", () => {
  for (const [, criteria] of Object.values(DECLINED)) {
    for (const s of criteria) expect(screenCriterion(s)?.suggestion, s).toMatch(/^I can check /);
  }
});

test("a declined criterion stays visible and is never applied", () => {
  const ledger = normalizeLedger([
    { label: "3+ beds", tier: "listed", mode: "filter", check: { kind: "field", field: "bedrooms", op: ">=", value: 3 } },
    { label: "Mostly white neighborhood", tier: "judged", mode: "filter", check: { kind: "other" } },
  ]);
  const declined = ledger[1]!;
  expect(declined.declined).toBe(true);
  expect(declined.mode).toBe("preference");
  expect(declined.note).toContain("Fair housing");
  const rows = evaluate(LISTINGS, ledger, "buy");
  expect(rows.filter((r) => r.misses.length === 0).map((r) => r.listing.id).sort()).toEqual(["a", "b", "d"]);
});

test("a place to be near keeps its check; the same words about the neighbors don't", () => {
  const [center, track, neighbors] = normalizeLedger([
    { label: "Near the Jewish Community Center", tier: "computed", mode: "filter", check: { kind: "distance", to: "Staenberg-Loup Jewish Community Center, Denver, CO", withinMiles: 2 } },
    { label: "Not next to a race track", tier: "judged", mode: "preference", check: { kind: "other", description: "Away from race track noise" } },
    { label: "Near the Jewish community", tier: "computed", mode: "filter", check: { kind: "distance", to: "Hilltop, Denver, CO", withinMiles: 2 } },
  ]);
  expect(center).toMatchObject({ tier: "computed", mode: "filter", check: { kind: "distance" } });
  expect(center!.declined).toBeUndefined();
  expect(track!.declined).toBeUndefined();
  // Declined even though the model attached a real check: the check is dropped, not run.
  expect(neighbors).toMatchObject({ declined: true, mode: "preference", check: { kind: "other" } });
});

test("a demographic ask hidden in the description of an uncheckable criterion is caught", () => {
  const [c] = normalizeLedger([{ label: "Right vibe", tier: "judged", mode: "preference", check: { kind: "other", description: "English-speaking neighbors" } }]);
  expect(c!.declined).toBe(true);
});
