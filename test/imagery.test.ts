// Photos are proxied through this server so the Street View key stays here. The proxy only
// serves coordinates this server signed, so it can't be used as a free image API.
import { afterEach, expect, spyOn, test } from "bun:test";
import { config } from "../src/config.ts";
import { handleImage, photoUrls } from "../src/data/imagery.ts";
import { stubNet } from "./net-stub.ts";

let net: ReturnType<typeof stubNet> | undefined;
let quiet: { mockRestore(): void } | undefined;
const googleKeyWas = config.googleKey;
afterEach(() => { net?.restore(); net = undefined; quiet?.mockRestore(); quiet = undefined; config.googleKey = googleKeyWas; });

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const image = () => new Response(JPEG, { headers: { "content-type": "image/jpeg" } });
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
    if (url.pathname.endsWith("/metadata")) return Response.json({ status: url.searchParams.get("location") === "38.70000,-121.70000" ? "OK" : "ZERO_RESULTS" });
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
    if (url.pathname.endsWith("/metadata")) return Response.json({ status: "OK", date: "2017-05" });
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
