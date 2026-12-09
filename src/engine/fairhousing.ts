/**
 * Fair-housing backstop. The model is told not to send demographic criteria; if
 * one arrives anyway, we keep it visible in the ledger as declined, never apply
 * it, and say what lawful, objective criterion could stand in.
 */
export type Declined = { reason: string; suggestion: string };

const GROUP = String.raw`(white|black|african[- ]american|hispanic|latin[oax]s?|asian|caucasian|arab|jewish|jews|muslims?|christians?|catholics?|mormons?|hindus?|sikhs?|buddhists?|gay|lesbian|lgbtq?\+?|queer|immigrants?|foreigners?|mexican|chinese|korean|indian|russian|somali)`;
const PEOPLE = String.raw`(neighbou?rhoods?|areas?|communit(y|ies)|neighbou?rs|people|residents|families|part of town|population|crowd)`;

const PLACE = String.raw`(neighbou?rhoods?|areas?|communit(y|ies)|streets?|blocks?|part of town|towns?|suburbs?|locations?|places?|zip( codes?)?)`;

const RULES: { re: RegExp; reason: string; suggestion: string }[] = [
  {
    re: new RegExp(String.raw`\b(race|racial|ethnic(ity)?|demographics?|diverse|diversity)\b`, "i"),
    reason: "Fair housing: HomesCafe doesn't search by who lives in an area",
    suggestion: "I can check objective things instead, like distance to a specific place, community center or place of worship.",
  },
  {
    // "mostly white" / "other Muslims nearby" / "Hispanic neighborhood", but not "no white carpet".
    re: new RegExp(String.raw`\b(mostly|mainly|predominantly|majority|lots of|full of|other|few|no|fewer|more)\s+${GROUP}(\s+(nearby|around|here|in the area))?\s*[.!]?$|\b${GROUP}\s+${PEOPLE}\b`, "i"),
    reason: "Fair housing: HomesCafe doesn't search by who lives in an area",
    suggestion: "I can check objective things instead, like distance to a specific place, community center or place of worship.",
  },
  {
    re: new RegExp([
      String.raw`\b(no (kids|children)|without (kids|children)|child[- ]?free|adults? only|families with (kids|children)|lots of (kids|families)|young (families|professionals|couples|people)|(full of|mostly) (retirees|families|students)|no (students|college kids)|singles)\b`,
      // "Family-friendly" describing a place is about who lives there; describing the home
      // ("family-friendly floor plan") it's about the house, and allowed.
      String.raw`\b(family|kid|child)[- ]?friendly\s+${PLACE}`,
      String.raw`\b${PLACE}\s+((that|which) (is|are)\s+|that's\s+)?(family|kid|child)[- ]?friendly\b`,
      String.raw`^\s*(a\s+|very\s+)?(family|kid|child)[- ]?friendly\s*[.!]?$`,
    ].join("|"), "i"),
    reason: "Fair housing: familial status is protected, so HomesCafe doesn't filter by who lives nearby",
    suggestion: "I can check nearby playgrounds, parks and schools instead.",
  },
  {
    re: /\b(no section ?8|section ?8[- ]free|no (vouchers|housing assistance|subsidi[sz]ed housing))\b/i,
    reason: "Fair housing: source of income is protected in many states",
    suggestion: "I can check the home itself instead: price, size, condition clues, or HOA.",
  },
  {
    re: /\b(no|without|away from) (disabled|handicapped|group homes?|halfway houses?)\b/i,
    reason: "Fair housing: disability is protected, so HomesCafe doesn't filter by who lives nearby",
    suggestion: "I can check objective features of the home and street instead.",
  },
];

export function screenCriterion(...texts: (string | undefined)[]): Declined | null {
  for (const t of texts) {
    if (!t) continue;
    for (const r of RULES) if (r.re.test(t.trim())) return { reason: r.reason, suggestion: r.suggestion };
  }
  return null;
}
