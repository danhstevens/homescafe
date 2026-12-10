// Photos are proxied through this server so the Street View key stays here. The proxy only
// serves coordinates this server signed, so it can't be used as a free image API.
import { afterEach, expect, spyOn, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { config } from "../src/config.ts";
import { handleImage, photoUrls } from "../src/data/imagery.ts";
import { stubNet } from "./net-stub.ts";

let net: ReturnType<typeof stubNet> | undefined;
let quiet: { mockRestore(): void } | undefined;
const googleKeyWas = config.googleKey;
afterEach(() => { net?.restore(); net = undefined; quiet?.mockRestore(); quiet = undefined; config.googleKey = googleKeyWas; });

/** A real JPEG, 640x400: `pixel(x, y)` gives each pixel's grey level. */
async function jpegOf(pixel: (x: number, y: number) => number): Promise<Uint8Array<ArrayBuffer>> {
  const w = 640, h = 400;
  const raw = new Uint8Array((w + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw[y * (w + 1) + 1 + x] = pixel(x, y);
  const chunk = (type: string, data: Uint8Array) => {
    const body = new Uint8Array([...new TextEncoder().encode(type), ...data]);
    const out = new Uint8Array(12 + data.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.length);
    out.set(body, 4);
    dv.setUint32(8 + data.length, Bun.hash.crc32(body));
    return out;
  };
  const ihdr = new Uint8Array(13);
  new DataView(ihdr.buffer).setUint32(0, w);
  new DataView(ihdr.buffer).setUint32(4, h);
  ihdr.set([8, 0, 0, 0, 0], 8); // 8-bit grey
  const png = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...chunk("IHDR", ihdr), ...chunk("IDAT", deflateSync(raw)), ...chunk("IEND", new Uint8Array()),
  ]);
  return new Uint8Array(await new Bun.Image(png).jpeg({ quality: 85 }).bytes());
}
// Brick-like detail everywhere: an ordinary street photo.
const detail = (x: number, y: number) => ((Math.floor(x / 6) + Math.floor(y / 4)) % 2 ? 70 : 180) + ((x * 7 + y * 13) % 23);
const JPEG = await jpegOf(detail);
// The same street with the house in the middle smoothed over, as Google blurs one on request.
const BLURRED = await jpegOf((x, y) => (x > 120 && x < 560 && y > 30 && y < 320 ? 140 + Math.round(10 * Math.sin(x / 90)) : detail(x, y)));
const image = (bytes: Uint8Array<ArrayBuffer> = JPEG) => new Response(bytes, { headers: { "content-type": "image/jpeg" } });
const get = (href: string) => handleImage(new URL(href));

test("a home gets a satellite photo always, and a Street View photo only when a key is configured", () => {
  config.googleKey = "";
  const plain = photoUrls(39.7392, -104.9903);
  expect(plain.streetView).toBeUndefined();
  expect(plain.satellite).toMatch(/^http:\/\/localhost:8787\/img\/sat\/39\.73920,-104\.99030\.jpg\?s=[\w-]{16}$/);

  config.googleKey = "google-test-key";
  const both = photoUrls(39.7392, -104.9903);
  expect(both.streetView).toMatch(/^http:\/\/localhost:8787\/img\/sv\/39\.73920,-104\.99030\.jpg\?s=[\w-]{16}$/);
  expect(JSON.stringify(both)).not.toContain("google-test-key"); // the key never reaches the widget
});

test("the proxy refuses anything this server didn't sign", async () => {
  const { satellite } = photoUrls(39.7392, -104.9903);
  const elsewhere = satellite.replace("39.73920", "40.00000");
  const asStreetView = satellite.replace("/img/sat/", "/img/sv/");
  expect((await get(elsewhere)).status).toBe(403);
  expect((await get(asStreetView)).status).toBe(403);
  expect((await get(satellite.replace(/\?s=.*/, ""))).status).toBe(403);
  expect((await get(satellite.replace(/\?s=.*/, "?s=short"))).status).toBe(403);
  expect((await get("http://localhost:8787/img/sat/39.7,-104.9.jpg?s=x")).status).toBe(404);
  expect((await get("http://localhost:8787/img/map/39.73920,-104.99030.jpg")).status).toBe(404);
});

test("a satellite photo is fetched once for the patch around the home, then served from the cache", async () => {
  net = stubNet((url) => (url.host === "server.arcgisonline.com" ? image() : undefined));
  const { satellite } = photoUrls(38.5, -121.5);

  const first = await get(satellite);
  expect(first.status).toBe(200);
  expect(first.headers.get("Content-Type")).toBe("image/jpeg");
  expect(first.headers.get("Cache-Control")).toBe("public, max-age=604800");
  expect(new Uint8Array(await first.arrayBuffer())).toEqual(JPEG);

  const q = net.queries()[0]!;
  expect(q).toMatchObject({ bboxSR: "4326", size: "640,400", format: "jpg", f: "image" });
  const [west, southEdge, east, northEdge] = q.bbox!.split(",").map(Number) as [number, number, number, number];
  expect((west + east) / 2).toBeCloseTo(-121.5, 6);
  expect((southEdge + northEdge) / 2).toBeCloseTo(38.5, 6);
  expect((northEdge - southEdge) * 111_320).toBeCloseTo(100, 0); // about 100 m tall

  expect((await get(satellite)).status).toBe(200);
  expect(net.calls).toHaveLength(1);
});

test("an imagery server that answers with something other than an image is a 502, and isn't kept", async () => {
  net = stubNet((url) => (url.host === "server.arcgisonline.com" ? new Response("<html>error</html>", { headers: { "content-type": "text/html" } }) : undefined));
  const { satellite } = photoUrls(38.6, -121.6);
  expect((await get(satellite)).status).toBe(502);
  expect((await get(satellite)).status).toBe(502);
  expect(net.calls).toHaveLength(2);
});

test("Street View is asked whether it has a photo (free) before the photo itself (billed)", async () => {
  config.googleKey = "google-test-key";
  net = stubNet((url) => {
    if (url.host !== "maps.googleapis.com") return undefined;
    if (url.pathname.endsWith("/metadata")) return Response.json({ status: url.searchParams.get("location") === "38.70000,-121.70000" ? "OK" : "ZERO_RESULTS", copyright: "© 2026 Google" });
    return image();
  });

  const none = await get(photoUrls(38.8, -121.8).streetView!);
  expect(none.status).toBe(404);
  expect(net.calls.map((c) => c.url.pathname)).toEqual(["/maps/api/streetview/metadata"]); // no billed request

  const found = await get(photoUrls(38.7, -121.7).streetView!);
  expect(found.status).toBe(200);
  expect(new Uint8Array(await found.arrayBuffer())).toEqual(JPEG);
  expect(net.calls.map((c) => c.url.pathname).slice(1)).toEqual(["/maps/api/streetview/metadata", "/maps/api/streetview"]);
  expect(net.queries()[2]).toEqual({ location: "38.70000,-121.70000", source: "outdoor", radius: "60", key: "google-test-key", size: "640x400", fov: "80" });

  // Shown again within the hour: neither request is repeated.
  expect((await get(photoUrls(38.7, -121.7).streetView!)).status).toBe(200);
  expect(net.calls).toHaveLength(3);
});

test("with no Street View key, or when the photo service is unreachable, the proxy says so instead of failing", async () => {
  config.googleKey = "google-test-key";
  const { streetView, satellite } = photoUrls(38.9, -121.9);
  config.googleKey = "";
  expect((await get(streetView!)).status).toBe(404);

  quiet = spyOn(console, "error").mockImplementation(() => {});
  const down = await get(satellite); // the network is off
  expect(down.status).toBe(502);
  expect(await down.text()).toBe("Image unavailable");
});

test("a Street View photo taken before the home was built isn't shown: it's the lot before, often another building", async () => {
  config.googleKey = "google-test-key";
  net = stubNet((url) => {
    if (url.host !== "maps.googleapis.com") return undefined;
    if (url.pathname.endsWith("/metadata")) return Response.json({ status: "OK", date: "2017-05", copyright: "© 2026 Google" });
    return image();
  });

  const before = await get(photoUrls(30.27116, -97.73153, 2021).streetView!);
  expect(before.status).toBe(404);
  expect(await before.text()).toBe("Street View predates the home");
  const sameYear = await get(photoUrls(30.27116, -97.73153, 2017).streetView!);
  expect(sameYear.status).toBe(404); // likely a construction site
  expect(net.calls.map((c) => c.url.pathname)).toEqual(["/maps/api/streetview/metadata"]); // no billed request

  expect((await get(photoUrls(30.27116, -97.73153, 1998).streetView!)).status).toBe(200);
  expect((await get(photoUrls(30.27117, -97.73153).streetView!)).status).toBe(200); // year unknown: shown

  // The year is signed, so it can't be dropped or changed to get the photo anyway.
  const signed = photoUrls(30.27116, -97.73153, 2021).streetView!;
  expect((await get(signed.replace("built=2021&", ""))).status).toBe(403);
  expect((await get(signed.replace("built=2021", "built=1990"))).status).toBe(403);
});

test("a house its owner had blurred in Street View falls back to satellite, and the photo isn't bought again", async () => {
  config.googleKey = "google-test-key";
  net = stubNet((url) => {
    if (url.host !== "maps.googleapis.com") return undefined;
    if (url.pathname.endsWith("/metadata")) return Response.json({ status: "OK", date: "2023-05", copyright: "© 2026 Google", pano_id: `pano-${url.searchParams.get("location")}` });
    return image(url.searchParams.get("location") === "39.61630,-104.78560" ? BLURRED : JPEG);
  });

  const blurred = await get(photoUrls(39.6163, -104.7856).streetView!);
  expect(blurred.status).toBe(404);
  expect(await blurred.text()).toBe("House blurred in Street View");
  expect((await get(photoUrls(39.6163, -104.7856).streetView!)).status).toBe(404);
  expect(net.calls.map((c) => c.url.pathname)).toEqual(["/maps/api/streetview/metadata", "/maps/api/streetview"]); // the billed photo, once

  const clear = await get(photoUrls(39.6164, -104.7856).streetView!);
  expect(clear.status).toBe(200); // the same street, house not blurred
});

test("a photo the blur check can't read is still shown", async () => {
  config.googleKey = "google-test-key";
  quiet = spyOn(console, "warn").mockImplementation(() => {});
  net = stubNet((url) => {
    if (url.host !== "maps.googleapis.com") return undefined;
    if (url.pathname.endsWith("/metadata")) return Response.json({ status: "OK", date: "2023-05", copyright: "© 2026 Google" });
    return image(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]));
  });
  expect((await get(photoUrls(39.6165, -104.7856).streetView!)).status).toBe(200);
});

test("a photosphere someone uploaded isn't shown as the home: it's often inside a bar or shop", async () => {
  config.googleKey = "google-test-key";
  net = stubNet((url) => {
    if (url.host !== "maps.googleapis.com") return undefined;
    if (url.pathname.endsWith("/metadata")) return Response.json({ status: "OK", date: "2017-07", copyright: "© Fabian Mach" });
    return image();
  });
  const uploaded = await get(photoUrls(30.26453, -97.7322).streetView!);
  expect(uploaded.status).toBe(404);
  expect(await uploaded.text()).toBe("No Google Street View here");
  expect(net.calls.map((c) => c.url.pathname)).toEqual(["/maps/api/streetview/metadata"]); // no billed request
});
