// Calls one tool on a running server and prints its text result.
//   bun scripts/call.ts <url> <tool> '<json arguments>'
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const [url = "http://localhost:8787/mcp", tool = "search_homes", json = "{}"] = process.argv.slice(2);
const client = new Client({ name: "call", version: "0" });
await client.connect(new StreamableHTTPClientTransport(new URL(url)));
const t0 = performance.now();
const r = await client.callTool({ name: tool, arguments: JSON.parse(json) });
console.log(`${tool}: ${Math.round(performance.now() - t0)} ms, isError ${r.isError ?? false}\n`);
console.log((r.content as { text: string }[])[0]?.text);
if (process.env.DUMP) await Bun.write(process.env.DUMP, JSON.stringify(r.structuredContent, null, 2));
await client.close();
