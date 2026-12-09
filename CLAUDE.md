# HomesCafe

A ChatGPT plugin (MCP server + widget) that finds US homes by any criteria. The README covers the product idea, data sources and setup; this file is the working notes for changing the code.

## Commands

```bash
bun install
bun run dev          # http://localhost:8787/mcp, restarts on change
bun test             # no network, no real cache (see test/setup.ts)
bun run typecheck
bun scripts/smoke.ts [url]   # drives a running server with the official MCP client
bun scripts/jev-eval.ts      # live-scores the fair-housing second opinion; rerun before changing its wording, threshold or model
```

`/dev/preview?args=<search JSON>` renders the widget outside ChatGPT against the local server. Run with `CACHE_ONLY=1` to guarantee no RentCast requests.

## Stack

Bun and TypeScript throughout: `Bun.serve` for HTTP, `bun:sqlite` for the cache and the places extract, `Bun.build` to inline the widget, `bun test` for tests. No Node-only tooling (no express, vite, jest, dotenv; Bun loads `.env` itself). The widget is Preact, bundled into a single HTML resource by `src/widget.ts`.

## Layout

- `src/mcp.ts`: tool definitions and the model instructions. The wording here is product behavior; change it deliberately.
- `src/search.ts`: the search pipeline (fetch, check, enrich, record lookups, rank, near misses, relaxations).
- `src/summary.ts`: the search result as the text the model reads, one function per section. Like the wording in `src/mcp.ts`, it is product behavior.
- `src/area.ts`: turns the area the model sent (city, ZIP, point, a named place or a school district) into what to fetch and which homes to keep. A named place is geocoded once; a place or district that can't be found, or a district name that matches several, is a `UserError`, never a fallback to somewhere else.
- `src/engine/`: pure logic. Ledger schema, evaluation and receipts, ordering, relaxations, price context, the fair-housing screen.
- `src/data/`: one module per outside source. Each caches and fails to "unknown".
- `widget/`: the ChatGPT widget. It imports types from `src/`, never runtime server code.

## Rules that hold everywhere

- **Unknown is never a pass.** Missing data produces an `unknown` receipt with the reason. Don't default a missing value to something that passes or fails.
- **Every criterion the user gave stays in the ledger**, including ones that can't be checked (`kind: "other"`) and ones that are declined (fair housing). Nothing is silently dropped.
- **The server decides fit, not the model.** Anything the model should say goes into the tool's text result; don't rely on it inferring from structured data.
- **Estimates are labeled as estimates** and never shown as an asking price.
- **All RentCast requests go through `rentcastFetch`** in `src/data/quota.ts`, so they're metered. Per-home lookups run only for homes about to be shown.
- **No owner names or mailing addresses** are stored or returned (`sanitize` in `src/data/records.ts`).
- **The server never fetches listing portals.** Links to them are for the user to open.

## Tests

Tests are hermetic: `test/setup.ts` points the cache at a temp file, blanks the RentCast key and makes any `fetch` throw. Keep it that way. Engine logic is tested through its pure functions (`evaluate`, `buildResult`, `relaxations`, `priceContexts`, `buildComparison`); name tests after the behavior they protect. When a test needs an outside source to answer, `test/net-stub.ts` (`stubNet`) answers the requests a test claims and records them; seed the cache instead when the source isn't what's being tested. `skipWaits` records the geocoder's one-second spacing instead of sitting through it. Don't use `mock.module`: it replaces the module for every test file in the run. When a test needs the pipeline to run, `test/rentcast-stub.ts` stands in for RentCast and records the requests: `test/mcp.test.ts` drives the real server through an MCP client, and `test/listings.test.ts` covers listing reuse and paging. CI (`.github/workflows/ci.yml`) runs the typecheck and the tests on every push.
