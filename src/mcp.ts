import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { config } from "./config.ts";
import { errorResult, runSearch, SearchInput, type SearchArgs } from "./search.ts";
import { summarize } from "./summary.ts";
import { widgetHtml } from "./widget.ts";
import { DetailsInput, detailsText, homeDetails, type DetailsArgs } from "./details.ts";
import { CompareInput, compareHomes, compareText, type CompareArgs } from "./compare.ts";

// Bump the version when the widget changes shape, so hosts fetch it again.
export const WIDGET_URI = "ui://widget/homescafe-v6.html";
const WIDGET_MIME = "text/html;profile=mcp-app";

// The first 512 characters matter most: ledger rules and fair housing.
const INSTRUCTIONS = `HomesCafe finds US homes (for sale or rent) by any criteria. Turn the user's words into a criteria ledger: one entry per thing they asked for; never drop one. mode=filter for what the user plainly asks for; preference only when they soften it (ideally, prefer, bonus, if possible). Fair housing: never pass criteria about who lives somewhere (race, religion, national origin, sex, disability, familial status, source of income); say you can't, and offer lawful objective criteria (a specific place, parks, schools).

If the user hasn't named an area, ask for one (city + state, ZIP, a neighborhood or landmark, a school district, or a point and radius) before searching. When they name a neighborhood or a landmark ("in Capitol Hill", "near Sloan's Lake"), search that place, not the whole city. School districts are checked by boundary only: say which district serves a home, never rate or rank districts or schools. Call search_homes once per new search; use market "all" when they're open to homes that aren't for sale. The widget lets the user edit criteria, sort the list and apply relaxations or narrowings themselves; don't search again for a follow-up the latest result answers ("which is closest to work?"); to put the list in a different order, call search_homes again with sort (it's served from cache). Always call compare_homes for "compare these", "A vs B" or "which is better for us" between 2-4 homes: it shows the side-by-side table and receipts in the widget, so don't build your own comparison table from the search result or the web. Call get_home_details for "tell me more" about one home. For homes from the latest search both are served from what it already looked up. Never invent facts about a home or describe a neighborhood's character from general knowledge; say a criterion is unknown when the receipt says unknown, and never present an estimate as an asking price. For "is this a good price?" use the price context in the results: it compares asking $/sqft with similar listings in the same search and is not an appraisal.`;

const SEARCH_DESCRIPTION = `Search active US listings (buy or rent) in an area and check each home against a criteria ledger. Returns ranked homes with per-criterion receipts (met / missed / unknown, with evidence and source), near misses that miss exactly one hard filter, and real counts for what would open the list up (when few homes fit) or narrow it down (when many do).

area: city + state, zipCode, or place for a neighborhood, district or landmark ("Capitol Hill, Denver, CO"). A neighborhood is searched by its mapped boundary; a park, lake, campus or a neighborhood with no mapped boundary is searched as a circle (1 mi unless the user gave a distance: pass it as radiusMiles), and the result says which, so tell the user. For "homes in the Cherry Creek school district" with no city or ZIP, pass schoolDistrict + state instead: the search covers the district's boundary. If the name matches several districts or none, the error lists what to ask.

Build one criterion per thing the user asked for, using their words for "label". Pick the check:
- field (tier listed): {kind:"field", field, op, value}. Fields: price (rent: monthly), bedrooms, bathrooms, squareFootage, lotSize (sqft), yearBuilt, hoaFee (monthly), daysOnMarket, pricePerSqft, propertyType (op "in", values: Single Family, Condo, Townhouse, Manufactured, Multi-Family, Apartment, Land). Ops include the value: "under $2,500" is op "<=" value 2500 (not 2499), "at least 3 beds" op ">=" 3.
- record (tier listed, from public records), one of three shapes:
  {kind:"record", feature: garage|pool|fireplace|centralAir, has?:true|false}
  {kind:"record", feature: garageSpaces|stories|propertyTax, op:">="|"<=", value}. Single-story = stories <= 1; propertyTax is dollars per year ("taxes under $5,000" = op "<=", value 5000).
  {kind:"record", feature: style|exterior|roof|view|heating|cooling|garageType|poolType|foundation, is:[recorded values that count], has?:false to rule them out}. Use the county's words: style Ranch, Rambler, Bungalow, Cape Cod, Colonial, Contemporary, Modern, Farm House, Split Level, Tudor, Victorian, Spanish, Mediterranean, Log Cabin, A-Frame; exterior Brick, Stone, Stucco, Wood, Log, Adobe, Vinyl; roof Metal, Tile, Slate, Shake, Asphalt; view Mountain, Lake, Ocean, Water, Waterfront, River, Creek, Golf Course, Park, City, Cul-de-sac, Corner; heating Forced Air, Radiant, Heat Pump, Baseboard, Gas, Electric; cooling Central, Evaporative; garageType Attached, Built-in, Detached, Carport; poolType In-Ground, Above-Ground, Community; foundation Slab, Crawl. "Brick ranch" = style is ["Ranch","Rambler"] plus exterior is ["Brick"]; "attached garage" = garageType is ["Attached","Built-in"]; "on a cul-de-sac" = view is ["Cul-de-sac"]. Counties record different things, so say these may come back unknown. Records have no basement field: use other.
- payment (computed, buying only): {kind:"payment", maxMonthly, downPercent?, ratePercent?, termYears?} for a monthly budget on a home for sale: "under $4,500 a month", "payment no more than $3,800". Pass the down payment, rate and term only when the user gave them; otherwise 20% down over 30 years at a rate the server assumes, and the ledger line says which. It's an estimate of principal and interest, HOA fee and property tax, without homeowner's or mortgage insurance: say so, name the assumptions, and invite the user's own rate and down payment. Property tax is looked up for the homes shown, so other homes read "so far" until it is: that's unknown, not a pass. For a rental use field price, not this. A purchase price ("under $750K") is field price, even alongside a payment.
- commute (computed): {kind:"commute", to:"Union Station, Denver, CO", maxMinutes, mode: drive|bike|walk|transit, rushHour}. Make "to" specific (landmark or address + city + state). Transit times aren't available: a transit commute stays "can't verify" (its receipt names the nearest rail station), so tell the user and offer the rail-station stand-in below.
- near (computed): {kind:"near", place: trailhead|park|playground|dog_park|grocery|school|cafe|library|hospital|pharmacy|gym|rail_station|golf_course|place_of_worship|beach|university, withinMiles, name?}. "Walkable" ≈ 0.5 mi, "near" ≈ 1 mi unless the user says otherwise. For a chain or brand of one of these types, add name, the short name people say, and any branch counts: "near a Trader Joe's" = place grocery, name "Trader Joe's"; "walkable to a Starbucks" = cafe, "Starbucks"; CVS = pharmacy; Planet Fitness = gym. A chain that isn't one of these types (Costco, Target, Home Depot, restaurants) can't be checked as "any branch": use distance when the user means one specific branch, otherwise kind "other". If the name isn't mapped near the homes, the ledger line says so and the check is unknown: tell the user, don't treat it as a miss. When a place stands in for something broader, set tier "judged" and say in the label that it's a stand-in: "good transit" / "near the train" = rail_station within 0.5 mi ("Rail station within 0.5 mi (stand-in for transit)"; rail only, buses aren't covered); "walkable neighborhood" = grocery or cafe within 0.5 mi.
- distance (computed): {kind:"distance", to:"<specific place, city, state>", withinMiles} for a named place (work, family, a school).
- flood (computed): {kind:"flood", avoid:"high"} for "not in a flood zone".
- schoolDistrict (computed): {kind:"schoolDistrict", name:"Cherry Creek"} for "in the X school district" when the area is a city, ZIP or place. Spell the name out (Austin Independent, not AISD). It checks the Census Bureau boundary: the district serving the address, not which school a child would attend, and not a rating. If no district by that name covers the area, the ledger line lists the districts that do; retry with the right one or ask.
- busyRoad: {kind:"busyRoad", minFeet:500} for quiet street / away from highways / low traffic. Keep tier "judged" for "quiet" (it's a proxy) and say so.
- other: {kind:"other", description} for anything else (judged: light, vibe, good schools, safety, a basement, an updated kitchen). Still include it so the user sees it in the ledger. "Good schools" can't be checked and districts aren't rated here: if the user names a district they want, use schoolDistrict; otherwise offer that or distance to a specific school.
mode: "filter" for anything the user states plainly as part of what they want: "single-story homes with a pool under $900K" is three filters, and so is "3 beds near a Trader Joe's, not in a flood zone". "preference" only when they soften it (ideally, prefer, would be nice, bonus, if possible, nice-to-have), with weight 1-5 for emphasis. Don't soften a requirement because few homes may meet it: the result offers to relax it with real counts.
sort: leave as "fit" unless the user asks for an order (cheapest first, newest, biggest, closest to work).`;

export function createServer() {
  const server = new McpServer({
    name: "homescafe",
    title: "HomesCafe",
    version: "0.3.0",
    websiteUrl: "https://github.com/danhstevens/homescafe",
    icons: [
      { src: `${config.publicUrl}/icon.png`, mimeType: "image/png", sizes: ["512x512"] },
      { src: `${config.publicUrl}/icon.svg`, mimeType: "image/svg+xml", sizes: ["any"] },
    ],
  }, { instructions: INSTRUCTIONS });

  server.registerResource(
    "homescafe-widget",
    WIDGET_URI,
    { mimeType: WIDGET_MIME, description: "HomesCafe results: criteria ledger, map, and home cards with fit receipts" },
    async () => ({
      contents: [{
        uri: WIDGET_URI,
        mimeType: WIDGET_MIME,
        text: await widgetHtml(),
        _meta: {
          ui: {
            prefersBorder: true,
            domain: config.publicUrl,
            csp: { connectDomains: [], resourceDomains: [config.publicUrl] },
          },
          "openai/widgetDescription": "Shows the criteria ledger, a map of every home shown (price pins), the outline of the area searched when it's a neighborhood, a named place, a school district or a radius, and the places criteria are measured from, ranked homes with photos, fit receipts and price context ($/sqft vs similar listings, days on market, earlier list price), near misses, and one-tap ways to open the list up when few homes fit or narrow it down when many do, each with a real count; the user can sort the list (best fit, price, newest, largest, closest) and tick homes to compare side by side. compare_homes results show a side-by-side table with a map. The user can switch criteria between must-have and nice-to-have, remove them, and re-run the search here.",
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

  server.registerTool(
    "get_home_details",
    {
      title: "Get home details",
      description: "Everything known about one home from search_homes results, by its id: listing price and history, public-record features (garage, pool, stories, heating/cooling, roof), last sale, property tax, nearby places (grocery, parks, schools, transit, trailheads), the school district serving the address, flood zone and distance to major roads. Use for \"tell me more about this one\" or questions a search result doesn't answer. Anything not returned is unknown; don't fill it in.",
      inputSchema: DetailsInput,
      annotations: { readOnlyHint: true, openWorldHint: true, destructiveHint: false, idempotentHint: true },
      _meta: {
        "openai/toolInvocation/invoking": "Pulling up the home's details",
        "openai/toolInvocation/invoked": "Home details ready",
      },
    },
    async (args) => {
      try {
        const d = await homeDetails(args as DetailsArgs);
        return { structuredContent: d, content: [{ type: "text", text: detailsText(d) }], isError: Boolean(d.error) };
      } catch (err) {
        console.error("get_home_details failed:", err);
        return { content: [{ type: "text", text: "Couldn't load this home's details right now." }], isError: true };
      }
    },
  );

  server.registerTool(
    "compare_homes",
    {
      title: "Compare homes",
      description: "Compare 2-4 homes from search_homes results side by side, by id: price, size, beds/baths, price context ($/sqft vs similar listings, days on market), each of the user's criteria with the receipts from their latest search, public-record features (garage, pool, fireplace, stories, tax) and surroundings (flood zone, nearest major road, school district, grocery, park, school, rail station). Use for \"compare the first two\", \"which is better for us\", \"A vs B\", every time, instead of writing a comparison table yourself. Shows a side-by-side table in the widget.",
      inputSchema: CompareInput,
      annotations: { readOnlyHint: true, openWorldHint: true, destructiveHint: false, idempotentHint: true },
      _meta: {
        ui: { resourceUri: WIDGET_URI },
        "openai/outputTemplate": WIDGET_URI,
        "openai/toolInvocation/invoking": "Lining the homes up",
        "openai/toolInvocation/invoked": "Homes compared",
        "openai/widgetAccessible": true,
      },
    },
    async (args) => {
      try {
        const c = await compareHomes(args as CompareArgs);
        return { structuredContent: c, content: [{ type: "text", text: compareText(c) }], isError: Boolean(c.error) };
      } catch (err) {
        console.error("compare_homes failed:", err);
        return { content: [{ type: "text", text: "Couldn't compare these homes right now." }], isError: true };
      }
    },
  );

  return server;
}
