import { join } from "node:path";
import { config } from "./config.ts";

const ROOT = join(import.meta.dir, "..");
let cache: Promise<string> | undefined;

/** Bundles widget/main.tsx + styles into one self-contained HTML document. */
async function build(): Promise<string> {
  const out = await Bun.build({
    entrypoints: [join(ROOT, "widget/main.tsx")],
    minify: true,
    target: "browser",
    format: "esm",
  });
  if (!out.success) throw new AggregateError(out.logs, "widget build failed");
  const js = (await out.outputs[0]!.text()).replace(/<\/script/gi, "<\\/script");
  const css = (await Bun.file(join(ROOT, "node_modules/leaflet/dist/leaflet.css")).text()) + (await Bun.file(join(ROOT, "widget/style.css")).text());
  const base = `<script>window.HOMESCAFE_ORIGIN=${JSON.stringify(config.publicUrl)}</script>`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style>${base}</head><body><div id="root"></div><script type="module">${js}</script></body></html>`;
}

export function widgetHtml(): Promise<string> {
  // Rebuild on every read in dev so widget edits show up without a restart.
  if (process.env.NODE_ENV !== "production") return build();
  return (cache ??= build());
}
