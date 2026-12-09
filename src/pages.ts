import { config } from "./config.ts";

/** Plain pages: the ones the plugin manifest links to, and what a browser sees at the server's address. */
const shell = (title: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · HomesCafe</title>
<link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48"><link rel="icon" href="/icon-small.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><style>body{font:16px/1.55 system-ui,sans-serif;max-width:680px;margin:48px auto;padding:0 20px;color:#1d2a25}h1{font-size:26px}h2{font-size:18px;margin-top:28px}a{color:#1F5F4A}</style>
</head><body>${body}<p style="margin-top:40px;color:#667"><a href="https://github.com/danhstevens/homescafe">HomesCafe</a> is a prototype.</p></body></html>`;

const PRIVACY = shell("Privacy", `<h1>Privacy</h1>
<p>HomesCafe has no accounts and doesn't ask who you are.</p>
<h2>What we receive</h2>
<p>The search you run: an area, buy or rent, and the criteria you described (for example "under 30 minutes to Union Station"). ChatGPT sends these to our server when it calls the search tool. We don't receive your name, email or the rest of your conversation. ChatGPT may attach a coarse location or language hint to a request; we don't use or store it.</p>
<h2>What we keep</h2>
<p>To save time and API calls, we cache results from data providers (listings, property records, routes, flood maps, places, geocoded addresses) for up to 30 days. Server logs record which tools ran, how long they took, and errors. We don't build profiles, sell data or show ads.</p>
<h2>Who else sees it</h2>
<p>To answer a search we send the area and the addresses or coordinates involved, never anything about you, to: RentCast (listings and property records), OpenStreetMap Nominatim (geocoding), OSRM and routing.openstreetmap.de (travel times), FEMA (flood maps), the US Census Bureau (roads and school district boundaries), Google Street View and Esri (photos).</p>
<h2>Property records</h2>
<p>Public property records can include owner names. We remove them before storing anything and never show them.</p>
<h2>Contact</h2>
<p>Questions or deletion requests: open an issue at <a href="https://github.com/danhstevens/homescafe/issues">github.com/danhstevens/homescafe</a>.</p>`);

const TERMS = shell("Terms", `<h1>Terms of use</h1>
<p>HomesCafe is a free prototype, provided as is, with no warranty.</p>
<p>Results come from third-party data that can be incomplete, out of date or wrong. Commute times at rush hour are estimates. Flood status reflects FEMA's published maps, not a property's actual risk. Price estimates for homes that aren't for sale are automated valuations, not appraisals. Check anything that matters with the listing agent, a licensed professional, or the source.</p>
<p>HomesCafe is not a real-estate broker and doesn't give financial, legal or insurance advice.</p>
<p>Don't use it to discriminate. It doesn't search by race, color, religion, national origin, sex, disability, familial status or source of income, and attempts to do so are declined.</p>`);

// The MCP endpoint only speaks to MCP clients, so a person who opens the server in a browser lands here.
const HOME = shell("A ChatGPT plugin for finding homes", `<h1><img src="/icon.svg" width="44" height="44" alt="" style="vertical-align:-10px;margin-right:12px">HomesCafe</h1>
<p>A ChatGPT plugin that finds US homes by any criteria: price and bedrooms, but also a commute at rush hour, flood zones, a trailhead nearby, a garage, a school district. Every home comes back with a receipt per criterion: met, missed or unknown, with the evidence.</p>
<h2>Use it in ChatGPT</h2>
<p>This address is a server for ChatGPT, not a website to search from. At <a href="https://chatgpt.com/plugins">chatgpt.com/plugins</a>, add a custom MCP server with this URL and no authentication:</p>
<p><code style="background:#eef3f0;padding:6px 10px;border-radius:6px;display:inline-block">${config.publicUrl}/mcp</code></p>
<p>Then start a chat, type <b>@</b>, pick HomesCafe and describe the home you want. For example: <i>Denver, 3+ beds under $750K, under 30 min to Union Station at rush hour, not in a flood zone, near a trailhead, garage, quiet street.</i></p>
<p>The <a href="https://github.com/danhstevens/homescafe#readme">README</a> has the step-by-step setup, how each kind of criterion is checked, and the data sources.</p>
<p><a href="/privacy">Privacy</a> · <a href="/terms">Terms</a></p>`);

const html = (s: string) => new Response(s, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=3600" } });
export const homePage = () => html(HOME);
export const privacyPage = () => html(PRIVACY);
export const termsPage = () => html(TERMS);
