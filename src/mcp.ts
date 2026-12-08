import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { config } from "./config.ts";
import { errorResult, runSearch, SearchInput, summarize, type SearchArgs } from "./search.ts";
import { widgetHtml } from "./widget.ts";

export const WIDGET_URI = "ui://widget/homescafe-v1.html";
const WIDGET_MIME = "text/html;profile=mcp-app";

// The first 512 characters matter most: ledger rules and fair housing.
const INSTRUCTIONS = `HomesCafe finds US homes (for sale or rent) by any criteria. Turn the user's words into a criteria ledger: one entry per thing they asked for; never drop one. Tier: listed (price, beds, baths, sqft, lot, year built, HOA, type), computed (commute, flood zone, nearby places), judged (quiet, light, vibe: can't verify). mode=filter only for must/at least/no more than/under; otherwise preference. Fair housing: never accept criteria about demographics (race, religion, national origin, sex, disability, familial status); decline them in the ledger and offer a lawful objective alternative.

Call search_homes once per new search. The widget lets the user edit criteria themselves; when they ask follow-up questions, answer from the latest tool result instead of searching again.`;

const SEARCH_DESCRIPTION = `Search active US listings (buy or rent) in an area and check each home against a criteria ledger. Returns ranked homes with per-criterion receipts (met / missed / unknown, with evidence).

How to build criteria:
- Include every criterion the user expressed, in their words for "label".
- listed tier: check {kind:"field", field, op, value}. Fields: price (rent: monthly), bedrooms, bathrooms, squareFootage, lotSize (sqft), yearBuilt, hoaFee (monthly), daysOnMarket, pricePerSqft, propertyType (op "in", values from: Single Family, Condo, Townhouse, Manufactured, Multi-Family, Apartment, Land).
- computed and judged tiers: check {kind:"other", description}. Still include them so the user sees them in the ledger.
- mode: "filter" only when the user used hard language (must, at least, no more than, under, max); otherwise "preference".
- Never include criteria about neighborhood demographics.`;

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
          "openai/widgetDescription": "Shows the criteria ledger and ranked homes with fit receipts. The user can inspect each home's evidence here.",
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
