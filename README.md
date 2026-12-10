<img src="plugin/assets/icon.svg" width="88" height="88" alt="HomesCafe icon: a coffee cup under a roof">

# HomesCafe

[![CI](https://github.com/danhstevens/homescafe/actions/workflows/ci.yml/badge.svg)](https://github.com/danhstevens/homescafe/actions/workflows/ci.yml)

**Search beyond beds and baths.** A ChatGPT plugin that finds US homes by any criteria.

> "3+ beds under $750K in Denver, under 30 minutes to Union Station at rush hour, not in a flood zone, near a trailhead, with a garage, on a quiet street."

HomesCafe turns a sentence like that into a list of criteria, checks every home in the area against each one with real data, and returns a ranked shortlist: met, missed or unknown, with the evidence and where it came from.

**Server:** `https://45-77-6-101.sslip.io/mcp`

---

## Try it in ChatGPT

Works on a free ChatGPT account. Adding a custom server is web-only, at [chatgpt.com](https://chatgpt.com). Once added, it also works in the ChatGPT desktop app; if the app was open, quit and reopen it so HomesCafe appears under `@`.

1. Open **Plugins** ([chatgpt.com/plugins](https://chatgpt.com/plugins)), select the **+** button, then **Add custom MCP server**.
2. Name it `HomesCafe`. Under **Connection**, enter `https://45-77-6-101.sslip.io/mcp`. HomesCafe has no sign-in, so leave authentication off.
3. Tick **I understand and want to continue**, select **Create as a plugin**, and check that it lists three tools: `search_homes`, `get_home_details` and `compare_homes`.
4. Start a new chat, type `@`, pick **HomesCafe**, and describe the home you want. Some starting points:
   - *Denver, 3+ beds under $750K, under 30 min to Union Station at rush hour, not in a flood zone, near a trailhead, garage, quiet street*
   - *2-bed rentals in Austin under $2,500, a 20-minute bike ride from UT, walkable to a grocery store*
   - *Single-story homes with a pool near a park in Phoenix 85018, including ones that aren't for sale*
   - *Condos in Capitol Hill, Denver with 2+ beds, close to light rail*
   - *3+ bed homes under $700K in the Cherry Creek school district in Colorado*

Editing criteria, applying a relaxation or comparing homes in the widget doesn't need another message. If a later chat message should search again, @-mention HomesCafe again.

There's also a packaged plugin (`scripts/package-plugin.sh` builds `dist/homescafe-plugin.zip` with the manifest, icon and an onboarding skill).

---

## The idea: "any criteria" means three kinds of criteria

The brief's key words are *any criteria*. Real home searches mix three kinds, and most products only handle the first:

| Tier | Examples | How HomesCafe checks it |
| --- | --- | --- |
| **Listed** | 3+ beds, under $750K, built after 1990, HOA under $200, garage, pool, single-story, brick ranch, attached garage, mountain view, property tax under $4,000 | Straight from the listing, or from public property records for features listings don't carry |
| **Computed** | 30 min to downtown at rush hour, not in a flood zone, half a mile to a park, near a trailhead, within a mile of a Trader Joe's, under $4,500 a month, in the Cherry Creek school district | Computed for each home from other data: routing, FEMA flood maps, OpenStreetMap, Census Bureau boundaries |
| **Judged** | quiet street, good transit, walkable, good light, nice vibe | Can't be verified from data. HomesCafe says which proxy it used, if any ("quiet street" becomes distance from highways and major roads, "good transit" a rail station within half a mile, each labeled as a proxy) |

Three rules follow from that:

1. **The model interprets; the server checks deterministically.** ChatGPT turns your words into a structured criteria ledger. The server evaluates every home against it and returns evidence. Whether a home fits never depends on the model's impression of it.
2. **Show the work.** Every criterion is visible in the widget with how it's checked. Every home has a receipt per criterion. Nothing you asked for is silently dropped: a criterion HomesCafe can't check still appears, marked "can't verify", so you know it was heard.
3. **Unknown is an answer.** A listing that doesn't state its HOA fee isn't treated as $0 HOA. A home outside FEMA's mapped panels is "unmapped", not "safe". An unknown never counts as a pass, and the model is told never to fill one in from general knowledge.

## Must-haves and nice-to-haves

Each criterion is either a **filter** (must-have: homes that miss it are out) or a **preference** (nice-to-have: it raises a home's rank, weighted 1–5). What you ask for plainly ("single-story homes with a pool under $900K") becomes a filter; something you soften ("ideally", "I'd prefer", "bonus if") becomes a preference. A must-have that leaves few homes isn't softened up front: the result offers to relax it, with counts.

You can flip any criterion between the two, or remove it in the widget. The search re-runs without another chat turn, and refinements are served from cache.

Ranking: homes that meet every must-have (verified, not just "not disproven") come first, then by fit score, then by fewer unknowns. At equal fit, homes you can act on today (listed) come before ones that aren't for sale.

You can also sort the list by price, newest, largest, or closest for any commute, distance or place criterion, from the widget or by asking ("cheapest first"). Sorting happens on the server across every match, not just the homes on screen, and verified homes still come first.

## Near misses and "what would open this up"

Real buyers trade off, so HomesCafe shows two things a filter UI can't:

- **Near misses:** homes that miss exactly one must-have, labeled with what they miss and by how much ("$18K over budget", "4 min over", "1 bed short"). The list is interleaved across the missed filters, so you see each kind of trade-off rather than six homes over budget.
- **Relaxations with counts:** for each must-have, how many more homes would fit if you loosened just that one by a natural step, or made it a nice-to-have: "Raise budget to $825K: +12 homes", "Make 'garage' a nice-to-have: +7". Counts come from homes actually checked, not estimates; when the original fetch was itself narrowed by that filter, the count is shown as "at least". One tap applies it. These appear only when the list is short (fewer than a dozen homes fit); with hundreds of matches, nobody needs a longer list.
- **Narrowing with counts:** when plenty of homes fit, the same idea runs the other way. For each nice-to-have, how many homes would remain if it became a must-have: "Make 'near a trailhead' a must-have: 34 fit". The count is of homes verified on every must-have, so it's the headline number after one tap. A nice-to-have that hasn't been checked for every home yet (a garage, from public records) isn't offered, because the count would be a guess.

## Beyond the basic search

- **Neighborhoods and named places.** People search "in Capitol Hill" or "near Sloan's Lake", not "in Denver". A neighborhood is searched by the boundary OpenStreetMap maps for it: HomesCafe fetches the circle that covers it and keeps only the homes inside. A park, lake or campus is searched by distance from its outline (a mile unless you say otherwise), so "within half a mile of Sloan's Lake" is measured from the shore, not from the middle of the water. Where OpenStreetMap has only a point for a neighborhood (LoDo, Wicker Park), the search is a circle around it and the result says so rather than implying exact edges. The map draws the area either way.
- **Chains by name.** "Within a mile of a Trader Joe's" or "walkable to a Starbucks" counts any branch of that chain, and the receipt names the one it found. It works for chains of the place types HomesCafe already maps (grocery stores, coffee shops, pharmacies, gyms and the rest), and the criterion says which mapped names it counted. A chain that isn't mapped anywhere near the homes (a typo, or one OpenStreetMap files as another kind of place, like Costco) is "can't be checked", not a miss for every home.
- **School districts.** "In the Cherry Creek school district" is checked against the Census Bureau's district boundaries. Name a district on its own and the search covers its boundary, drawn on the map; name it along with a city or ZIP and it becomes a criterion, with a receipt saying which district each home is in. Where a state splits elementary and high school districts, a home is in one of each and either counts. A name that matches several districts gets a question back instead of a guess. This is the district serving the address: it isn't a school's attendance zone, and HomesCafe doesn't rate districts or schools.
- **A monthly budget.** Buyers think in payments, not prices. "Under $4,500 a month" is checked as an estimated payment: principal and interest on the asking price, plus the HOA fee from the listing and the latest property tax bill from public records. Each card shows the figure and the receipt shows the parts and the loan terms (20% down over 30 years unless you say otherwise; the rate is yours if you give one, and labeled as assumed if not). Tax is looked up only for the homes shown, and each part can only add to the payment, so a home already over the limit is a miss without a lookup, while a home under it reads "so far" and stays unknown until its tax is in. A condo or townhouse with no HOA fee stated anywhere stays unknown too. Homeowner's and mortgage insurance aren't included, and the criterion says so.
- **Two commutes.** Households rarely have one anchor. "Under 30 min for me to Union Station and under 40 for my partner to Anschutz" is two commute criteria, each checked and shown on the map.
- **Price context.** For listed homes: asking $/sqft against the median of similar listings (same ZIP and type first, widening only if there aren't enough), days on market against typical, and an earlier listing at a different price. Clearly labeled as a comparison with similar listings, not an appraisal. Outliers that look like bad data are flagged and kept out of "best value" answers.
- **Compare.** Tick 2–4 homes, or ask "compare the first two". You get a side-by-side table: basics, price context, each of your criteria with the same receipts, public-record features, and surroundings (flood zone, nearest major road, school district, grocery, park, school, rail station), with the best value in each row marked and an "only differences" switch.
- **Homes that aren't for sale.** Results don't have to be for sale. With "include homes that aren't for sale", HomesCafe also searches public property records, so you see every home that fits, with the ones you can buy or rent today marked. Those homes have no asking price; any price shown is labeled as an estimate.
- **Follow-ups in chat.** Every tool result is also useful as text, so ChatGPT can answer "which of these is closest to work?" from the results without searching again. "Tell me more about this one" fetches one home's full details.

## Fair housing

The Fair Housing Act prohibits steering by race, color, religion, national origin, sex, disability or familial status, and many states add source of income. HomesCafe won't search, rank or comment on who lives somewhere, including indirect asks like "lots of young professionals" or "no section 8".

This is enforced in up to three places:

1. **The model's instructions** (the first lines of the server instructions, plus an onboarding skill) tell it to decline such criteria and offer lawful, objective ones instead: a specific place, parks, playgrounds, schools by name.
2. **A server-side backstop.** If a demographic criterion arrives anyway, the server keeps it visible in the ledger as **Not used**, with the reason and a suggestion, and never applies it. Keeping it visible matters: silently dropping it would hide the decision from the user.

The backstop asks whether a criterion is about who lives somewhere, not whether it contains a sensitive word. "Near a race track", "diverse restaurants nearby" and "near the Jewish Community Center" are places and things, and they go through to the search. "Jewish community", "gay-friendly area", "English-speaking neighbors" and "away from public housing" are about the neighbors, and they're declined. Both lists are tables in `test/fairhousing-phrasings.ts`, checked by `test/fairhousing.test.ts`, about 90 phrasings each way, so a change that makes the screen blunter or leakier fails a test. It's still pattern matching and won't catch every phrasing; the model's instructions are the first line.

3. **An optional second opinion.** With a `TYPESAFE_API_KEY`, each search also asks TypeSafe's Jev model, in one request, whether each criterion the rules let through is about who lives in an area. It runs while the area is looked up: for a named place that hides it, and for a ZIP or city it adds about a tenth of a second. At or above `JEV_DECLINE_AT` (0.75) the criterion is declined the same way, with the ledger naming the second opinion as the reason. It can only add declines, never lift one the rules made. If it's slow (`JEV_TIMEOUT_MS`, 800 ms), down or the key is unset, the rules alone decide, as before. The model version is pinned (`JEV_MODEL`) and answers are cached per wording, so the same criterion gets the same answer. Every decline the rules missed is logged, and so is any answer from 0.5 up that stayed under the threshold. Those log lines show where a new rule and test row belong. The two layers cover each other: the rules are strongest on familial status and on facilities (group homes, sober living), where the model is weakest, and the model catches rephrasings no rule anticipates ("somewhere we'd blend in", "not too many immigrants"). `bun scripts/jev-eval.ts` scores it live against every phrasing in `test/fairhousing-phrasings.ts`. Rerun it before changing the question, the threshold or the model.

There's no crime data in HomesCafe. Crime statistics are a common demographic proxy, and doing that responsibly needs further consideration.

## Data sources and their limits

| Data | Source | Limits, and how HomesCafe handles them |
| --- | --- | --- |
| Listings (sale and long-term rental) | [RentCast](https://www.rentcast.io/api) API | No photos or descriptions. Up to 2,000 listings per area per search; when an area has more, the result says so. Listing history shows relists, not price cuts within one listing. |
| Garage (and whether it's attached), pool, fireplace, central air, stories, style, exterior, roof, view, heating and cooling type, foundation, yearly property tax, last sale | RentCast public property records | One API request per home, so they're looked up only for homes about to be shown (up to 30 per search, or 60 when the feature is a must-have and the first homes checked don't have it; cached 30 days). Counties record different things: Denver records the exterior and garage type for most homes, the style for some, and a view for none. A feature the record doesn't describe is unknown, and the receipt says so; when it is described, the receipt quotes the county's words ("Exterior: Frame / Masonry"). There is no basement field, so a basement stays "can't verify". Owner names and mailing addresses are stripped before anything is stored. |
| Monthly payment | Arithmetic on the asking price, with the HOA fee from the listing and property tax from RentCast public records | An estimate, not a loan quote. No insurance or mortgage insurance. The rate is the user's, or an assumed one (`MORTGAGE_RATE_PERCENT`, 6.5 by default) that every receipt labels as assumed; there is no live rate source. Property tax is the latest bill on record, which a sale can change. Costs the same per-home record lookups as a garage or pool criterion. |
| Homes not for sale, value and rent estimates | RentCast property records and AVM | Estimates are labeled as estimates and never presented as an asking price. |
| Drive, bike and walk times | OpenStreetMap routing (public OSRM servers) | Free-flow, no live traffic. "Rush hour" is free-flow × 1.35 and labeled as an estimate. **There are no transit times**: a transit commute shows as "can't check" rather than a guess, its receipt names the nearest rail station, and "a rail station within half a mile" is offered as a labeled stand-in (rail only; bus stops aren't covered). |
| Flood zones | FEMA National Flood Hazard Layer | Areas outside FEMA's mapped panels are "unmapped", which is unknown, not safe. |
| Parks, trailheads, grocery, schools, rail stations and 11 other place types | OpenStreetMap: a national extract (1.07M places, with outlines for 424K parks, campuses and other areas) | Straight-line distance. Coverage depends on what volunteers have mapped. A chain is matched by the name on the map, within these place types only: warehouse clubs, department stores and restaurants aren't in the extract. Schools come without ratings or attendance zones. |
| School districts | US Census Bureau TIGERweb: unified, elementary and secondary district boundaries | The district serving an address, not which school a child would attend, and no ratings. An address inside no mapped district is unknown. District names are the official ones (Denver Public Schools is "Denver County School District 1"), so a name is matched on its distinguishing words and the result says which district it was read as. |
| Busy roads (the "quiet street" proxy) | US Census TIGER primary and secondary roads | Distance from highways and major roads; a proxy, never presented as a noise measurement. |
| Geocoding destinations, and neighborhoods or landmarks named as the search area | OpenStreetMap Nominatim | A destination that can't be found makes its criterion unknown instead of guessed. A search area that can't be found is an error that says what to try, never a search of somewhere else. Neighborhood boundaries are what volunteers have mapped: some cities have them, some have only a point, and the result says which was used. |
| Photos | Google Street View (when the free metadata check finds imagery) and Esri satellite | See below. |
| Map | Esri gray canvas tiles, proxied through the server | |

If a source is slow or down, its criteria come back unknown with the reason, and the search still answers. The server waits up to 20 seconds for computed checks, then answers with what it has.

### Photos

Listing photos are licensed through MLSs, and an MLS data license wasn't possible on this timeline. Scraping Zillow or Realtor.com is against their terms and fragile, so instead each home shows a Street View image of the actual address and a satellite view of the lot (which often tells you more about the street and yard than a listing's best angle), plus a one-tap "Search on Zillow" link the user opens themselves. The server never fetches portal pages. A commercial version would license listing photos and descriptions through an MLS feed.

## Cost and reliability

RentCast is the only metered source.

- Listings are cached per area for 24 hours. Near misses, relaxations and later refinements are served from cache.
- Per-home lookups (records, estimates) run only for homes on screen, are capped per search, and are cached for 30 days.

Everything computed (routes, flood tiles, roads, geocodes) is cached by location for 30 days. After a search has run once, refining it is near-instant.

## How it works

```
ChatGPT ──MCP (Streamable HTTP)──▶ Bun server ──▶ RentCast, OSRM, FEMA, Census, Nominatim, Google
   │                                  │
   └── widget (Preact, MCP Apps) ◀────┘  SQLite: cache, request meter, national places extract
```

- **Server:** Bun + TypeScript, `@modelcontextprotocol/sdk`, zod-validated inputs. Three tools: `search_homes` (renders the widget), `get_home_details`, and `compare_homes` (renders the side-by-side view). The widget calls `search_homes` itself when you edit criteria.
- **Widget:** Preact, bundled and inlined into one HTML resource. Talks to the host through the MCP Apps bridge, falling back to `window.openai`. Criteria ledger with must-have/nice-to-have toggles, map with price pins, the outline of the area searched and the places criteria are measured from, cards with photos and receipts, sorting, near misses, relaxations, narrowings and compare.

| Path | What's there |
| --- | --- |
| `src/mcp.ts` | Tool definitions and the model instructions |
| `src/search.ts` | Search pipeline: fetch, check, enrich, look up records, rank, near misses, relaxations |
| `src/summary.ts` | The search result as the text the model reads, one function per section |
| `src/area.ts` | The search area: city, ZIP, point and radius, or a named place or school district resolved to its boundary |
| `src/engine/` | Criteria ledger, evaluation and receipts, computed checks, ordering, relaxations, price context, fair-housing screen |
| `src/data/` | One module per data source, each cached and failing to "unknown" |
| `src/compare.ts`, `src/details.ts` | Compare and home-details tools |
| `widget/` | The ChatGPT widget |
| `scripts/` | Deploy, places extract build, smoke tests, demo warm-up, RentCast meter, icon rendering |
| `plugin/` | Plugin manifest, icons (SVG sources; `scripts/icons.ts` renders the PNG and ICO) and onboarding skill |
| `test/` | `bun test` suite (374 tests; no network, no API keys, no real cache) |

### Running it locally

```bash
bun install
cp .env.example .env        # add a RentCast key; Google Maps (Street View) and TypeSafe (fair-housing second opinion) keys are optional
bun run dev                 # http://localhost:8787/mcp
bun test
```

`/dev/preview?args=<search JSON>` renders the widget outside ChatGPT, and it mimics ChatGPT's host behavior closely enough to catch widget bugs locally. Without the national places extract (`scripts/build-places.sh` builds it on a server with ~15 GB free), place checks fall back to live Overpass queries. `bun scripts/smoke.ts <url>` exercises a running server with the official MCP client.

### Tests

`bun test` runs 374 tests in under a second, with no API keys and no network; GitHub Actions runs them and the typecheck on every push.

- **The engine** (evaluation, ranking, relaxations, narrowing, price context, the fair-housing screen) is tested through its pure functions. The receipts and the loosening steps are table tests: one row per kind of criterion, with the exact words the user reads.
- **The server end to end:** `test/mcp.test.ts` connects the official MCP client to the real server over an in-memory transport, with only RentCast stubbed. It covers what ChatGPT sees: the instructions, the three tools, the widget resource, a full search, details, compare, and what comes back when arguments are wrong or the listings provider is down.
- **The search area:** `test/area.test.ts` covers how a named place becomes an area (boundary, distance from an outline, or a labeled circle), what happens when the geocoder doesn't know it or is down, and the one request a new place costs.
- **School districts:** `test/districts.test.ts` covers matching the name a user says to official district names, the receipts for homes inside, outside and in no mapped district, a district as the search area, and what happens when the name is ambiguous or the Census service is down.
- **The outside sources:** `test/sources.test.ts` and `test/imagery.test.ts` answer each service's requests from a stub (`test/net-stub.ts`) and check the request sent, how the answer is read, what is cached, and that a failure becomes "unknown" or an error instead of a wrong answer: FEMA flood zones, Census roads, routing, geocoding, the Overpass fallback and the image proxy. `test/enrich.test.ts` runs the computed checks (commute, distance, places, flood, busy roads) on top of the same stubs, including what a search says when routing is slow or down.
- **Home details:** `test/details.test.ts` asserts the full text the model reads for a listed home, a rental, a home with no public record and one known only from records.
- **What costs money:** `test/listings.test.ts` pins down when a refined search reuses listings already fetched and how many pages a new area costs; `test/search.test.ts` pins down the per-home lookups (which homes get a public-record or estimate request, the budget for each, and that lookups stop when the provider starts failing); and the end-to-end test asserts the exact RentCast requests a search makes.

## What I'd build next

- **Transit and real traffic.** GTFS-based transit times (OpenTripPlanner) and a traffic-aware router for rush hour, replacing the free-flow estimate.
- **Licensed listing data.** MLS photos and descriptions, which would also make judged criteria like "good light" partly checkable.
- **More kinds of places.** Warehouse clubs, department stores, hardware stores and restaurants in the places extract, so "near a Costco" or "near a Chipotle" can be checked the way "near a Trader Joe's" is.
- **Schools.** School attendance zones and ratings. District boundaries are checked today; which school a home is zoned for, and how good it is, are not, so "good schools" is still a judged criterion.
- **Saved searches and "what changed".** New listings and price drops since you last looked, which is when a search turns into a habit.
- **Real noise data.** The Bureau of Transportation Statistics' national transportation noise map would replace the busy-road proxy.
- **Self-hosted routing and geocoding.** The public OSRM and Nominatim servers have no uptime guarantee.
