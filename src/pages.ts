/** Plain pages the plugin manifest links to. */
const shell = (title: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · HomesCafe</title>
<link rel="icon" href="/icon.svg"><style>body{font:16px/1.55 system-ui,sans-serif;max-width:680px;margin:48px auto;padding:0 20px;color:#1d2a25}h1{font-size:26px}h2{font-size:18px;margin-top:28px}a{color:#1F5F4A}</style>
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

const html = (s: string) => new Response(s, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=3600" } });
export const privacyPage = () => html(PRIVACY);
export const termsPage = () => html(TERMS);
