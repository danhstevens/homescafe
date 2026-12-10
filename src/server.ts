import { existsSync } from "node:fs";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { config } from "./config.ts";
import { createServer } from "./mcp.ts";
import { widgetHtml } from "./widget.ts";
import { rentcastUsage } from "./data/quota.ts";
import { handleImage } from "./data/imagery.ts";
import { handleTile } from "./data/tiles.ts";
import { homePage, privacyPage, termsPage } from "./pages.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, Authorization, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID",
  "Access-Control-Expose-Headers": "Mcp-Session-Id",
};

function withCors(res: Response): Response {
  for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
  return res;
}

/** Stateless MCP: a fresh server + transport per request. No sessions to lose on restart. */
async function handleMcp(req: Request): Promise<Response> {
  const server = createServer();
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try {
    return await transport.handleRequest(req);
  } finally {
    // JSON responses are complete once handleRequest resolves.
    void transport.close();
    void server.close();
  }
}

const asset = (name: string, type: string) => () =>
  new Response(Bun.file(`plugin/assets/${name}`), { headers: { "Content-Type": type, "Cache-Control": "public, max-age=86400" } });

const httpServer = Bun.serve({
  port: config.port,
  idleTimeout: 120,
  routes: {
    "/health": () => Response.json({ ok: true, rentcast: Boolean(config.rentcastKey), streetView: Boolean(config.googleKey), places: existsSync(config.placesPath), cacheOnly: config.cacheOnly, rentcastBudget: rentcastUsage() }),
    "/": homePage,
    "/privacy": privacyPage,
    "/terms": termsPage,
    // The icons (scripts/icons.ts renders the PNG and ICO from the SVGs).
    "/icon.svg": asset("icon.svg", "image/svg+xml"),
    "/icon.png": asset("icon.png", "image/png"),
    "/icon-small.svg": asset("icon-small.svg", "image/svg+xml"),
    "/favicon.ico": asset("favicon.ico", "image/x-icon"),
    "/apple-touch-icon.png": asset("apple-touch-icon.png", "image/png"),
    "/app-icon.png": asset("app-icon.png", "image/png"),
    // Dev convenience: view the bare widget in a browser.
    "/widget-preview": async () => new Response(await widgetHtml(), { headers: { "Content-Type": "text/html" } }),
    // Dev only: widget + fake host running the demo search against this server.
    "/dev/preview": async () => process.env.NODE_ENV === "production"
      ? new Response("Not found", { status: 404 })
      : new Response(await (await import("./dev-preview.ts")).previewHtml(), { headers: { "Content-Type": "text/html" } }),
  },
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/mcp") {
      if (req.method === "OPTIONS") return withCors(new Response(null, { status: 204 }));
      return withCors(await handleMcp(req));
    }
    if (url.pathname.startsWith("/img/") && req.method === "GET") return withCors(await handleImage(url));
    if (url.pathname.startsWith("/tiles/") && req.method === "GET") return withCors(await handleTile(url));
    return new Response("Not found", { status: 404 });
  },
});

console.log(`HomesCafe MCP listening on http://localhost:${httpServer.port}/mcp (public: ${config.publicUrl})`);
