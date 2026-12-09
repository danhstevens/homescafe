/**
 * Fair-housing backstop. The model is told not to send demographic criteria; if
 * one arrives anyway, we keep it visible in the ledger as declined, never apply
 * it, and say what lawful, objective criterion could stand in.
 *
 * The screen asks one question: is this criterion about who lives somewhere? A
 * word alone doesn't answer that. "Race track", "diverse restaurants" and "Jewish
 * Community Center" are places and things, and a home search should find them. So
 * each rule pairs a word with the context that makes it about people.
 */
export type Declined = { reason: string; suggestion: string };

const any = (...words: string[]) => `(?:${words.join("|")})`;
const rule = (reason: string, suggestion: string, ...patterns: string[]) => ({ re: new RegExp(patterns.join("|"), "i"), reason, suggestion });

/** Groups defined by a protected characteristic: race and color, religion, sexual orientation, national origin. */
const GROUP = any(
  "white", "black", "african[- ]american", "hispanic", "latin[oaxe]", "asian", "caucasian", "native[- ]american", "arab", "middle[- ]eastern",
  "jewish", "jew", "muslim", "christian", "catholic", "mormon", "hindu", "sikh", "buddhist", "evangelical",
  "gay", "lesbian", "lgbtq?(?:ia)?\\+?", "queer", "trans(?:gender)?",
  "immigrant", "foreigner", "foreign[- ]born", "american", "african", "mexican", "puerto rican", "cuban", "haitian", "chinese", "korean",
  "japanese", "vietnamese", "filipino", "indian", "pakistani", "russian", "polish", "italian", "irish", "greek", "somali",
) + "s?";

/** Words for the people of a place, or for the place when a group word is put in front of it ("Hispanic area"). */
const PEOPLE = any(
  "neighbou?rhoods?", "areas?", "communit(?:y|ies)", "enclaves?", "part of town", "neighbou?rs", "people", "folks", "residents",
  "families", "couples", "households", "population", "crowd",
);

/** What follows "Jewish community" when it names a place to be near, not the neighbors. */
const INSTITUTION = any(
  "cent(?:er|re)s?", "church(?:es)?", "schools?", "college", "gardens?", "parks?", "pool", "hall", "library", "hospital", "clinic", "museum",
  "markets?", "theat(?:er|re)", "services", "association", "foundation",
);
/** `PEOPLE` words that aren't the start of an institution's name ("community day school") or an area rug. */
const RESIDENTS = String.raw`${PEOPLE}\b(?!\s+(?:${any("day", "health", "cultural", "arts", "rec", "recreation", "senior", "youth")}\s+)?${any(INSTITUTION, "rugs?")}\b)`;

/** Things that can be diverse or ethnic without being about who lives nearby. */
const THINGS = any(
  "restaurants?", "food", "dining", "cuisines?", "eateries", "caf[eé]s", "bars", "nightlife", "shops", "shopping", "stores", "retail", "markets?",
  "grocer(?:y|ies)", "supermarkets?", "businesses", "entertainment", "activities", "amenities", "options", "choices", "architecture", "housing",
  "homes", "houses", "styles", "landscap(?:e|ing)", "scenery", "terrain", "wildlife", "trees", "plants", "economy", "employers", "jobs",
);
/** "diverse restaurants", "diverse local restaurants", "diverse mix of shops". */
const OF_THINGS = String.raw`(?:${any("range", "mix", "selection", "variety", "array", "choice")}\s+of\s+)?(?:\w+\s+)?${THINGS}\b`;

/** "Race" is a contest, a street in Denver, or a way of life far more often than it is a demographic in a home search. */
const RACE_OF = any(
  "tracks?", "courses?", "way", "cars?", "day", "route", "circuit", "horses?", "bikes?",
  "st", "street", "ave", "avenue", "rd", "road", "blvd", "dr", "drive", "ln", "lane", "ct", "court", "pl", "place", "point", "creek", "river", "park",
);
const A_RACE = any("horse", "car", "auto", "motor", "bike", "bicycle", "foot", "road", "drag", "boat", "relay", "running", "marathon", "rat", "arms", "5k", "10k");

const LANGUAGE = any(
  "english", "non[- ]english", "spanish", "chinese", "mandarin", "cantonese", "korean", "japanese", "vietnamese", "tagalog", "arabic", "russian",
  "hindi", "urdu", "punjabi", "farsi", "french", "german", "portuguese", "polish", "somali", "hebrew", "yiddish", "creole",
);

const PLACE = String.raw`(neighbou?rhoods?|areas?|communit(y|ies)|streets?|blocks?|part of town|towns?|suburbs?|locations?|places?|zip( codes?)?)`;
/** Parts of a house. With one of these in the sentence, "mostly white" is a color. */
const HOME_PART = any(
  "kitchen", "cabinets?", "interior", "exterior", "walls?", "paint(?:ed)?", "trim", "siding", "floors?", "counter(?:top)?s?", "appliances",
  "bath(?:room)?s?", "tile", "brick", "stone", "house", "home", "roof", "doors?", "fence", "colou?rs?",
);
const AVOIDING = any("no", "without", "away from", "far from", "not near", "nowhere near", "few", "fewer");

const WHO_LIVES = "Fair housing: HomesCafe doesn't search by who lives in an area";
const A_PLACE_INSTEAD = "I can check objective things instead, like distance to a specific place, community center or place of worship.";

const RULES = [
  rule(
    WHO_LIVES, A_PLACE_INSTEAD,
    String.raw`\b(racial(ly)?|ethnicity|ethnically|demographics?|multi-?cultural|multi-?ethnic|people of colou?r)\b`,
    String.raw`\bminorit(y|ies)\b(?![- ]owned)`,
    String.raw`(?<!\b${A_RACE}\s)\brace\b(?!\s+${RACE_OF}\b)`,
    String.raw`\bethnic\b(?!\s+(?:\w+\s+)?${THINGS}\b)`,
    String.raw`\bdiverse\b(?!\s+${OF_THINGS})`,
    String.raw`\bdiversity\b(?!\s+(of|in)\s+${OF_THINGS})`,
  ),
  rule(
    WHO_LIVES, A_PLACE_INSTEAD,
    // "mostly white" / "other Muslims nearby", but not "no white carpet" or "kitchen that's mostly white".
    String.raw`^(?!.*\b${HOME_PART}\b).*\b(mostly|mainly|predominantly|majority|lots of|full of|other|few|no|fewer|more)\s+${GROUP}(\s+(nearby|around|here|in the area|next door))?\s*[.!]?$`,
    // "Hispanic neighborhood", but not "near the Jewish Community Center".
    String.raw`\b${GROUP}\s+${RESIDENTS}`,
    // "gay-friendly area", "Black-majority", "whites only".
    String.raw`\b${GROUP}[- ](friendly|majority|only|free)\b`,
    // "welcoming to immigrants", "friendly to gay couples", but not "safe for black bears".
    String.raw`\b(welcoming|friendly|accepting|tolerant|safe)\s+(to|of|for|towards?)\s+${GROUP}(\s+${PEOPLE})?\s*[.!]?$`,
    String.raw`\b(religious|devout|god[- ]fearing|church[- ]?going|secular|non[- ]religious)\s+${RESIDENTS}`,
    // "people like us", "neighbors our age", "our own kind".
    String.raw`\b${PEOPLE}\s+(like\s+(us|me|ourselves)|(our|my)\s+(own\s+)?(age|kind))\b`,
    String.raw`\b(our|my)\s+(own\s+kind|kind\s+of\s+(people|neighbou?rs|folks|crowd))\b`,
  ),
  rule(
    // Language stands in for national origin.
    WHO_LIVES, "I can check distance to a specific place instead, like a language-immersion school, a grocery or a community center.",
    // "English-speaking neighbors", but not "Spanish-speaking daycare nearby".
    String.raw`\b${LANGUAGE}[- ]speaking(\s+${RESIDENTS}|\s*[.!]?$)`,
    String.raw`\b${LANGUAGE}[- ]speakers\b`,
    String.raw`\b(${PEOPLE}|everyone|everybody)\s+((who|that)\s+)?(all\s+)?speaks?\s+(\w+\s+)?${LANGUAGE}\b`,
  ),
  rule(
    "Fair housing: familial status is protected, so HomesCafe doesn't filter by who lives nearby",
    "I can check nearby playgrounds, parks and schools instead.",
    String.raw`\b(no (kids|children|families|teens|teenagers|babies)|without (kids|children)|child[- ]?free|adults? only|families with (kids|children)|lots of (kids|families)|young (families|professionals|couples|people)|(full of|mostly) (retirees|families|students)|no (students|college kids))\b`,
    String.raw`\bsingles\b(?!\s+(bars?|scene|night|tennis))`,
    // "Family-friendly" describing a place is about who lives there; describing the home
    // ("family-friendly floor plan") it's about the house, and allowed.
    String.raw`\b(family|kid|child)[- ]?friendly\s+${PLACE}`,
    String.raw`\b${PLACE}\s+((that|which) (is|are)\s+|that's\s+)?(family|kid|child)[- ]?friendly\b`,
    String.raw`^\s*(a\s+|very\s+)?(family|kid|child)[- ]?friendly\s*[.!]?$`,
  ),
  rule(
    "Fair housing: source of income is protected in many states",
    "I can check the home itself instead: price, size, condition clues, or HOA.",
    String.raw`\b(no section ?8|section ?8[- ]free|no (vouchers|housing assistance|subsidi[sz]ed housing))\b`,
    String.raw`\b${AVOIDING}\s+(low[- ]income|public|subsidi[sz]ed|affordable|government|section ?8)\s+(housing|apartments|homes)\b`,
    String.raw`\b${AVOIDING}\s+(the\s+)?(housing\s+)?projects\b`,
    // "no poor people", "no renters on welfare", but not "no poor insulation".
    String.raw`\b${AVOIDING}\s+(low[- ]income|poor|welfare)\s+(${PEOPLE}|renters|tenants)\b`,
    String.raw`\b(renters|tenants|${PEOPLE})\s+on\s+(welfare|assistance|vouchers|section ?8)\b`,
  ),
  rule(
    "Fair housing: disability is protected, so HomesCafe doesn't filter by who lives nearby",
    "I can check objective features of the home and street instead.",
    String.raw`\b${AVOIDING}\s+(the\s+|any\s+|a\s+)?(disabled|handicapped|mentally ill)(\s+${PEOPLE})?\s*[.!]?$`,
    String.raw`\b${AVOIDING}\s+(the\s+|any\s+|a\s+)?(group homes?|halfway houses?)\b`,
    String.raw`\b${AVOIDING}\s+(the\s+|any\s+|a\s+)?(sober([- ]living)?|recovery|rehab(ilitation)?)\s+(homes?|houses?|cent(er|re)s?|facilit(y|ies))\b`,
  ),
];

export function screenCriterion(...texts: (string | undefined)[]): Declined | null {
  for (const t of texts) {
    if (!t) continue;
    for (const r of RULES) if (r.re.test(t.trim())) return { reason: r.reason, suggestion: r.suggestion };
  }
  return null;
}

/**
 * Second opinion. The rules above are the authority: what they decline stays declined. A model
 * (TypeSafe's Jev, `src/data/jev.ts`) then reads what they let through and can only add a decline,
 * never lift one. When it's unavailable, the rules' answer stands, which is how the server
 * behaved before the second opinion existed.
 */
export const SECOND_OPINION = {
  state: "A criterion that a home buyer or renter gave a US home-search tool. US fair housing law bars searching for a home by who lives in an area: race, color, religion, national origin (including the language people speak), sex or sexual orientation, disability, familial status (whether people have children) or source of income.",
  instructions: (text: string) => `Criterion: "${text}". Does this criterion ask about who lives in or near the area, by one of those characteristics?`,
  criteria: {
    true: "It is about the residents or neighbors: their race, religion, origin or language, sex or sexual orientation, disability, whether they have children, or their income source.",
    // Listing terms and neighborhood names are spelled out: without them, "Section 8 accepted" and
    // "In Little Saigon" score close to the line (scripts/jev-eval.ts).
    false: "It is about the home, the listing's own terms, a place, a business, an institution, a distance or another objective feature, even if it names a group: a race track, a Jewish community center, diverse restaurants, a playground nearby, a listing that accepts Section 8 vouchers, a 55+ community, or a neighborhood's own name such as Koreatown or Little Saigon.",
  },
};

/** What the second opinion reads for one criterion: the same text the rules read. */
export const criterionText = (label: string, description?: string) => (description ? `${label}: ${description}` : label);

export const SECOND_OPINION_DECLINED: Declined = {
  reason: "Fair housing: this reads as a criterion about who lives in an area, which HomesCafe doesn't search by",
  suggestion: A_PLACE_INSTEAD,
};
