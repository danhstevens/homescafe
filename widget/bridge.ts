import { App } from "@modelcontextprotocol/ext-apps";

/**
 * Host bridge. Prefers the MCP Apps standard (ui/* over postMessage via App),
 * falls back to window.openai in ChatGPT, and feature-detects everything.
 */
type OpenAiGlobals = {
  toolOutput?: unknown;
  toolInput?: unknown;
  theme?: "light" | "dark";
  callTool?: (name: string, args: unknown) => Promise<{ structuredContent?: unknown }>;
  openExternal?: (o: { href: string }) => void;
};
const openai = (): OpenAiGlobals | undefined => (window as unknown as { openai?: OpenAiGlobals }).openai;

export type Listener<T> = (data: T) => void;

export function connectBridge<T>(handlers: {
  onResult: Listener<T>;
  onInput?: Listener<Record<string, unknown>>;
  onTheme?: Listener<"light" | "dark">;
}) {
  const app = new App({ name: "homescafe-widget", version: "0.1.0" }, {}, { autoResize: true });
  let connected = false;

  app.ontoolinput = (p) => handlers.onInput?.((p.arguments ?? {}) as Record<string, unknown>);
  app.ontoolresult = (r) => { if (r.structuredContent) handlers.onResult(r.structuredContent as T); };
  app.onhostcontextchanged = (ctx) => { if (ctx.theme) handlers.onTheme?.(ctx.theme); };

  // ChatGPT may have results ready before the handshake finishes.
  const oa = openai();
  if (oa?.toolOutput) handlers.onResult(oa.toolOutput as T);
  if (oa?.toolInput) handlers.onInput?.(oa.toolInput as Record<string, unknown>);
  if (oa?.theme) handlers.onTheme?.(oa.theme);
  window.addEventListener("openai:set_globals", (e) => {
    const g = (e as CustomEvent<{ globals: OpenAiGlobals }>).detail?.globals;
    if (g?.toolOutput) handlers.onResult(g.toolOutput as T);
    if (g?.theme) handlers.onTheme?.(g.theme);
  });

  if (window.parent !== window) {
    app.connect().then(() => {
      connected = true;
      const ctx = app.getHostContext();
      if (ctx?.theme) handlers.onTheme?.(ctx.theme);
    }).catch((err) => console.warn("MCP Apps handshake failed; using window.openai if present", err));
  }

  return {
    async callTool<R>(name: string, args: Record<string, unknown>): Promise<R | undefined> {
      if (connected) return (await app.callServerTool({ name, arguments: args })).structuredContent as R | undefined;
      const r = await openai()?.callTool?.(name, args);
      return r?.structuredContent as R | undefined;
    },
    openLink(href: string) {
      if (connected) return void app.openLink({ url: href }).catch(() => window.open(href, "_blank", "noopener"));
      const oa = openai();
      if (oa?.openExternal) return oa.openExternal({ href });
      window.open(href, "_blank", "noopener");
    },
  };
}
