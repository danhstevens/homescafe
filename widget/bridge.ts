import { App } from "@modelcontextprotocol/ext-apps";

/**
 * Host bridge. Prefers the MCP Apps standard (ui/* over postMessage via App),
 * falls back to window.openai in ChatGPT, and feature-detects everything.
 */
type ToolResult = { structuredContent?: unknown; content?: { type: string; text?: string }[] };
type OpenAiGlobals = {
  toolOutput?: unknown;
  toolInput?: unknown;
  theme?: "light" | "dark";
  displayMode?: string;
  callTool?: (name: string, args: unknown) => Promise<ToolResult>;
  openExternal?: (o: { href: string }) => void;
  setWidgetState?: (s: unknown) => Promise<void>;
  requestDisplayMode?: (o: { mode: string }) => Promise<unknown>;
};
const openai = (): OpenAiGlobals | undefined => (window as unknown as { openai?: OpenAiGlobals }).openai;

export type Listener<T> = (data: T) => void;
export type Bridge = ReturnType<typeof connectBridge>;

export function connectBridge<T>(handlers: {
  onResult: Listener<T>;
  onInput?: Listener<Record<string, unknown>>;
  onTheme?: Listener<"light" | "dark">;
  onDisplayMode?: Listener<string>;
}) {
  const app = new App({ name: "homescafe-widget", version: "0.2.0" }, {}, { autoResize: true });
  let connected = false;

  app.ontoolinput = (p) => handlers.onInput?.((p.arguments ?? {}) as Record<string, unknown>);
  app.ontoolresult = (r) => { if (r.structuredContent) handlers.onResult(r.structuredContent as T); };
  app.onhostcontextchanged = (ctx) => {
    if (ctx.theme) handlers.onTheme?.(ctx.theme);
    if (ctx.displayMode) handlers.onDisplayMode?.(ctx.displayMode);
  };

  // ChatGPT may have results ready before the handshake finishes.
  const oa = openai();
  if (oa?.toolOutput) handlers.onResult(oa.toolOutput as T);
  if (oa?.toolInput) handlers.onInput?.(oa.toolInput as Record<string, unknown>);
  if (oa?.theme) handlers.onTheme?.(oa.theme);
  if (oa?.displayMode) handlers.onDisplayMode?.(oa.displayMode);
  window.addEventListener("openai:set_globals", (e) => {
    const g = (e as CustomEvent<{ globals: OpenAiGlobals }>).detail?.globals;
    if (g?.toolOutput) handlers.onResult(g.toolOutput as T);
    if (g?.theme) handlers.onTheme?.(g.theme);
    if (g?.displayMode) handlers.onDisplayMode?.(g.displayMode);
  });

  if (window.parent !== window) {
    app.connect().then(() => {
      connected = true;
      const ctx = app.getHostContext();
      if (ctx?.theme) handlers.onTheme?.(ctx.theme);
      if (ctx?.displayMode) handlers.onDisplayMode?.(ctx.displayMode);
    }).catch((err) => console.warn("MCP Apps handshake failed; using window.openai if present", err));
  }

  return {
    /** Calls a server tool; returns its structured content and text, or throws. */
    async callTool<R>(name: string, args: Record<string, unknown>): Promise<{ data?: R; text: string }> {
      const r: ToolResult | undefined = connected
        ? (await app.callServerTool({ name, arguments: args })) as ToolResult
        : await openai()?.callTool?.(name, args);
      if (!r) throw new Error("This host doesn't let the widget run searches");
      const text = (r.content ?? []).map((c) => c.text ?? "").join("\n");
      return { data: r.structuredContent as R | undefined, text };
    },
    /** Tells the model what the user changed in the widget, so follow-ups use it. */
    tellModel(text: string) {
      if (connected) return void app.updateModelContext({ content: [{ type: "text", text }] }).catch(() => undefined);
      void openai()?.setWidgetState?.({ latestSearch: text });
    },
    openLink(href: string) {
      if (connected) return void app.openLink({ url: href }).catch(() => window.open(href, "_blank", "noopener"));
      const oa = openai();
      if (oa?.openExternal) return oa.openExternal({ href });
      window.open(href, "_blank", "noopener");
    },
    canExpand(): boolean {
      if (connected) return Boolean(app.getHostContext()?.availableDisplayModes?.includes("fullscreen"));
      return Boolean(openai()?.requestDisplayMode);
    },
    expand(mode: "fullscreen" | "inline" = "fullscreen") {
      if (connected) return void app.requestDisplayMode({ mode }).catch(() => undefined);
      void openai()?.requestDisplayMode?.({ mode });
    },
  };
}
