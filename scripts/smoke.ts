// Drives the running server with the official MCP client over Streamable HTTP.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const url = process.argv[2] ?? "http://localhost:8787/mcp";
const client = new Client({ name: "smoke", version: "0" });
await client.connect(new StreamableHTTPClientTransport(new URL(url)));
console.log("server instructions:", client.getInstructions()?.slice(0, 80), "…");

const { tools } = await client.listTools();
for (const t of tools) console.log("tool:", t.name, JSON.stringify(t._meta), JSON.stringify(t.annotations));

const { resources } = await client.listResources();
console.log("resources:", resources.map((r) => `${r.uri} (${r.mimeType})`));
const res = await client.readResource({ uri: resources[0]!.uri });
const c = res.contents[0] as { text: string; mimeType: string; _meta: unknown };
console.log("widget html:", c.text.length, "bytes", c.mimeType, JSON.stringify(c._meta));

const r = await client.callTool({
  name: "search_homes",
  arguments: {
    area: { city: process.env.CITY ?? "Denver", state: process.env.STATE ?? "CO" },
    intent: process.env.INTENT ?? "buy",
    criteria: [
      { label: "3+ beds", tier: "listed", mode: "filter", check: { kind: "field", field: "bedrooms", op: ">=", value: 3 } },
      { label: "Under $750K", tier: "listed", mode: "filter", check: { kind: "field", field: "price", op: "<=", value: 750000 } },
      { label: "Built after 1990", tier: "listed", mode: "preference", check: { kind: "field", field: "yearBuilt", op: ">=", value: 1990 } },
      { label: "Under 30 min to downtown at rush hour", tier: "computed", mode: "filter", check: { kind: "other" } },
      { label: "Quiet street", tier: "judged", mode: "preference", check: { kind: "other" } },
    ],
  },
});
console.log("isError:", r.isError);
console.log((r.content as { text: string }[])[0]!.text);
const sc = r.structuredContent as { results: unknown[] };
console.log("structured results:", sc.results.length, JSON.stringify(sc.results[0] ?? null).slice(0, 600));
await client.close();
