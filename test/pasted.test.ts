// The tracking number field takes a link to a tracking page: whose number it is, and just the number saved.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { ctx, d1 } from "./helpers/d1.ts";
import { readPasted } from "../src/carriers/pasted.ts";
import { app } from "../src/worker/api.ts";
import { ensureSchema } from "../src/worker/migrate.ts";
import type { Shipment } from "../src/worker/db.ts";
import type { Env } from "../src/worker/env.ts";

const UPS = "1Z999AA10123456784", FEDEX = "327439719584", USPS = "9235322791205295525152";
const read = (s: string) => { const p = readPasted(s); return [p.number, p.verified]; };

test("carrier links", () => {
  assert.deepEqual(read(`https://www.ups.com/track?loc=en_US&tracknum=${UPS}&requester=ST/trackdetails`), [UPS, "ups"]);
  assert.deepEqual(read(`https://www.ups.com/track?track=yes&trackNums=${UPS.toLowerCase()}`), [UPS, "ups"]);
  assert.deepEqual(read(`https://www.fedex.com/fedextrack/?trknbr=${FEDEX}&trkqual=2460000000~${FEDEX}~FX`), [FEDEX, "fedex"]);
  assert.deepEqual(read(`www.fedex.com/apps/fedextrack/?tracknumbers=${FEDEX}`), [FEDEX, "fedex"]);
  assert.deepEqual(read(`https://tools.usps.com/go/TrackConfirmAction?qtc_tLabels1=${USPS}`), [USPS, "usps"]);
  assert.deepEqual(read(`https://tools.usps.com/go/TrackConfirmAction?tLabels=${USPS}%2C`), [USPS, "usps"]);
  assert.deepEqual(read(`https://tools.usps.com/tracking/${USPS}`), [USPS, "usps"]);
});

test("other links", () => {
  // A store's page, a redirect with the link inside, a message around the link.
  assert.deepEqual(read(`https://shop.example.com/orders/100234/track/${UPS}?lang=en`), [UPS, "ups"]);
  assert.deepEqual(read(`https://www.google.com/url?q=${encodeURIComponent(`https://www.ups.com/track?loc=en_US&tracknum=${UPS}`)}&sa=D`), [UPS, "ups"]);
  assert.deepEqual(read(`Track it here: https://www.ups.com/track?tracknum=${UPS}`), [UPS, "ups"]);
  assert.deepEqual(read("https://www.dhl.com/us-en/home/tracking.html?tracking-id=1234567890&submit=1"), ["1234567890", null]);
  assert.deepEqual(read("https://www.ups.com/us/en/home"), ["", null]);
});

test("a plain number is read as before", () => {
  assert.deepEqual(readPasted(" 1z999aa1 0123-456784 "), { number: UPS, carriers: ["ups"], verified: "ups", link: false });
  assert.deepEqual(readPasted("jd0146-0000"), { number: "JD01460000", carriers: [], verified: null, link: false });
});

const realFetch = globalThis.fetch;
beforeEach(() => { globalThis.fetch = (async () => new Response("{}", { status: 500 })) as typeof fetch; });
afterEach(() => { globalThis.fetch = realFetch; });

test("adding and editing with a link saves the number and its carrier", async () => {
  const { db } = d1();
  await ensureSchema(db);
  const x = ctx();
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, { method, headers: { Authorization: "Basic " + btoa("x:test-pass"), "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }, { DB: db, APP_PASSWORD: "test-pass" } as Env, x.ctx);
    await x.settle();
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const link = `https://www.ups.com/track?loc=en_US&tracknum=${UPS}&requester=ST/trackdetails`;
  // As the web page asks, and as app builds up to 0.6 do ("&" not encoded).
  for (const q of [encodeURIComponent(link), link]) assert.deepEqual((await call("GET", `/api/detect?n=${q}`)).body, { number: UPS, carriers: ["ups"], verified: "ups" });

  const s = (await call("POST", "/api/shipments", { tracking_number: link })).body.shipment as Shipment;
  assert.deepEqual([s.tracking_number, s.carrier, s.title], [UPS, "ups", UPS]);
  assert.equal((await call("POST", "/api/shipments", { tracking_number: UPS })).status, 409);

  const edited = (await call("PATCH", `/api/shipments/${s.id}`, { tracking_number: `https://www.fedex.com/fedextrack/?trknbr=${FEDEX}` })).body as unknown as Shipment;
  assert.deepEqual([edited.tracking_number, edited.carrier], [FEDEX, "fedex"]);

  const bad = await call("PATCH", `/api/shipments/${s.id}`, { tracking_number: "https://www.ups.com/us/en/home" });
  assert.equal(bad.status, 400);
  assert.match(String(bad.body.error), /no tracking number in that link/);
});
