import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { config } from "./config.ts";
import { errorResult, runSearch, SearchInput, summarize, type SearchArgs } from "./search.ts";
import { widgetHtml } from "./widget.ts";

export const WIDGET_URI = "ui://widget/homescafe-v1.html";
const WIDGET_MIME = "text/html;profile=mcp-app";

// The first 512 characters matter most: ledger rules and fair housing.
const INSTRUCTIONS = `HomesCafe finds US homes (for sale or rent) by any criteria. Turn the user's words into a criteria ledger: one entry per thing they asked for; never drop one. mode=filter only for must/at least/no more than/under; otherwise preference. Fair housing: never pass criteria about who lives somewhere (race, religion, national origin, sex, disability, familial status, source of income); say you can't, and offer lawful objective criteria (a specific place, parks, schools).

If the user hasn't named an area, ask for one (city + state, ZIP, or a point and radius) before searching. Call search_homes once per new search. The widget lets the user edit criteria and apply relaxations themselves; answer follow-up questions from the latest tool result instead of searching again. Never invent facts about a home that aren't in the result; say a criterion is unknown when the receipt says unknown.`;

const SEARCH_DESCRIPTION = `Search active US listings (buy or rent) in an area and check each home against a criteria ledger. Returns ranked homes with per-criterion receipts (met / missed / unknown, with evidence and source), near misses that miss exactly one hard filter, and relaxations with real counts.

Build one criterion per thing the user asked for, using their words for "label". Pick the check:
- field (tier listed): {kind:"field", field, op, value}. Fields: price (rent: monthly), bedrooms, bathrooms, squareFootage, lotSize (sqft), yearBuilt, hoaFee (monthly), daysOnMarket, pricePerSqft, propertyType (op "in", values: Single Family, Condo, Townhouse, Manufactured, Multi-Family, Apartment, Land).
- record (tier listed, from public records): {kind:"record", feature: garage|pool|fireplace|centralAir, has?:true|false} or {kind:"record", feature: garageSpaces|stories, op:">="|"<=", value}. Single-story = stories <= 1.
- commute (computed): {kind:"commute", to:"Union Station, Denver, CO", maxMinutes, mode: drive|bike|walk|transit, rushHour}. Make "to" specific (landmark or address + city + state).
- near (computed): {kind:"near", place: trailhead|park|playground|dog_park|grocery|school|cafe|library|hospital|pharmacy|gym|rail_station|golf_course|place_of_worship|beach|university, withinMiles}. "Walkable" ≈ 0.5 mi, "near" ≈ 1 mi unless the user says otherwise.
- distance (computed): {kind:"distance", to:"<specific place, city, state>", withinMiles} for a named place (work, family, a school).
- flood (computed): {kind:"flood", avoid:"high"} for "not in a flood zone".
- busyRoad: {kind:"busyRoad", minFeet:500} for quiet street / away from highways / low traffic. Keep tier "judged" for "quiet" (it's a proxy) and say so.
- other: {kind:"other", description} for anything else (judged: light, views, vibe, good schools, safety). Still include it so the user sees it in the ledger.
mode: "filter" only for hard language (must, at least, no more than, under, max); otherwise "preference" with weight 1-5 for emphasis.`;

export function createServer() {
  const server = new McpServer({ name: "homescafe", version: "0.1.0" }, { instructions: INSTRUCTIONS });

  server.registerResource(
    "homescafe-widget",
    WIDGET_URI,
    { mimeType: WIDGET_MIME, description: "HomesCafe results: criteria ledger and home cards with fit receipts" },
    async () => ({
      contents: [{
        uri: WIDGET_URI,
        mimeType: WIDGET_MIME,
        text: await widgetHtml(),
        _meta: {
          ui: {
            prefersBorder: true,
            csp: { connectDomains: [], resourceDomains: [config.publicUrl] },
          },
          "openai/widgetDescription": "Shows the criteria ledger, ranked homes with photos and fit receipts, near misses, and one-tap relaxations. The user can switch criteria between must-have and nice-to-have, remove them, and re-run the search here.",
        },
      }],
    }),
  );

  server.registerTool(
    "search_homes",
    {
      title: "Search homes",
      description: SEARCH_DESCRIPTION,
      inputSchema: SearchInput,
      annotations: { readOnlyHint: true, openWorldHint: true, destructiveHint: false, idempotentHint: true },
      _meta: {
        ui: { resourceUri: WIDGET_URI },
        "openai/outputTemplate": WIDGET_URI,
        "openai/toolInvocation/invoking": "Checking homes against your criteria",
        "openai/toolInvocation/invoked": "Homes checked",
        // The widget re-runs this tool when the user edits criteria or applies a relaxation.
        "openai/widgetAccessible": true,
      },
    },
    async (args) => {
      try {
        const result = await runSearch(args as SearchArgs);
        return { structuredContent: result, content: [{ type: "text", text: summarize(result) }] };
      } catch (err) {
        console.error("search_homes failed:", err);
        const result = errorResult(err, args as SearchArgs);
        return { structuredContent: result, content: [{ type: "text", text: result.error! }], isError: true };
      }
    },
  );

  return server;
}
