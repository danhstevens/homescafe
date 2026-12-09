import { widgetHtml } from "./widget.ts";
import { DEMO } from "../scripts/demo.ts";

/**
 * Dev only: the widget outside ChatGPT, with a stand-in `window.openai` that
 * calls this server's /mcp endpoint. Runs the demo search on load (or ?args=<json>), so edits and
 * relaxations in the widget exercise the real tool.
 */
const harness = (args: unknown) => `<script>
(() => {
  let id = 0;
  async function callTool(name, args) {
    const res = await fetch("/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } }),
    });
    const json = await res.json();
    if (json.error) throw new Error(json.error.message);
    return json.result;
  }
  const theme = new URLSearchParams(location.search).get("theme") || "light";
  window.openai = {
    theme,
    displayMode: "inline",
    callTool,
    openExternal: ({ href }) => window.open(href, "_blank", "noopener"),
    // Like ChatGPT: a changed widget state re-sends every global, the original toolOutput included.
    setWidgetState: async (s) => {
      const same = JSON.stringify(s) === JSON.stringify(window.openai.widgetState);
      window.openai.widgetState = s;
      if (!same) window.dispatchEvent(new CustomEvent("openai:set_globals", { detail: { globals: { ...window.openai } } }));
    },
    requestDisplayMode: async ({ mode }) => {
      window.openai.displayMode = mode;
      window.dispatchEvent(new CustomEvent("openai:set_globals", { detail: { globals: { displayMode: mode } } }));
    },
  };
  const override = new URLSearchParams(location.search).get("args");
  callTool("search_homes", override ? JSON.parse(override) : ${JSON.stringify(args)}).then((r) => {
    window.openai.toolOutput = r.structuredContent;
    window.dispatchEvent(new CustomEvent("openai:set_globals", { detail: { globals: { toolOutput: r.structuredContent } } }));
  });
})();
</script>`;

export async function previewHtml(): Promise<string> {
  const html = await widgetHtml();
  return html.replace('<div id="root"></div>', `${harness(DEMO)}<div id="root" style="max-width:760px;margin:0 auto"></div>`);
}
