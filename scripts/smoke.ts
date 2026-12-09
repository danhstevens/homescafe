// Drives a running server with the official MCP client over Streamable HTTP.
//   bun scripts/smoke.ts [url]     (default http://localhost:8787/mcp)
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { DEMO } from "./demo.ts";
import type { SearchResult } from "../src/search.ts";

const url = process.argv[2] ?? "http://localhost:8787/mcp";
const client = new Client({ name: "smoke", version: "0" });
await client.connect(new StreamableHTTPClientTransport(new URL(url)));
console.log("server instructions:", client.getInstructions()?.slice(0, 80), "…");

const { tools } = await client.listTools();
for (const t of tools) console.log("tool:", t.name, JSON.stringify(t._meta));

const { resources } = await client.listResources();
const res = await client.readResource({ uri: resources[0]!.uri });
const c = res.contents[0] as { text: string; mimeType: string; _meta: unknown };
console.log("widget:", resources[0]!.uri, c.text.length, "bytes", c.mimeType, JSON.stringify(c._meta));

const criteria = [
  ...DEMO.criteria,
  { label: "Mostly white neighborhood", tier: "judged" as const, mode: "preference" as const, check: { kind: "other" as const } },
];
const t0 = performance.now();
const r = await client.callTool({ name: "search_homes", arguments: { ...DEMO, criteria } });
console.log(`\nsearch_homes: ${Math.round(performance.now() - t0)} ms, isError ${r.isError ?? false}\n`);
console.log((r.content as { text: string }[])[0]!.text);
const sc = r.structuredContent as SearchResult;
console.log(`\nstructured: ${sc.results.length} results, ${sc.nearMisses.length} near misses, ${sc.relaxations.length} relaxations, photos ${JSON.stringify(sc.results[0]?.photos)}`);

const photo = sc.results[0]?.photos?.streetView ?? sc.results[0]?.photos?.satellite;
if (photo) {
  const img = await fetch(photo);
  console.log("photo:", img.status, img.headers.get("content-type"), (await img.arrayBuffer()).byteLength, "bytes");
  const forged = await fetch(photo.replace(/s=[^&]+/, "s=forged"));
  console.log("forged signature:", forged.status);
}
await client.close();
