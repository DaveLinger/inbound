// The page routes (docs/page-profiles.md, phase 1): profiles with an ETag, one queue for Amazon and
// the carriers whose claims the old queues respect, page reads for both kinds, and the status
// feature flag that tells a new app it can use them. Made-up numbers throughout.
import assert from "node:assert/strict";
import { test, before } from "node:test";
import { d1, ctx } from "./helpers/d1.ts";
import { app } from "../src/worker/api.ts";
import { prepare } from "../src/worker/settings.ts";
import { createShipment, getShipment, getClientState, OWNER, type Shipment } from "../src/worker/db.ts";
import type { Env } from "../src/worker/env.ts";

const { shim, db } = d1();
const PASSWORD = "pages-test-password";
const env = { DB: db, APP_PASSWORD: PASSWORD, RELAY_URL: "http://relay.invalid", TIMEZONE: "America/New_York" } as Env;
const AUTH = { Authorization: "Basic " + btoa("x:" + PASSWORD) };

globalThis.fetch = (async () => new Response(JSON.stringify({ error: "offline in tests" }), { status: 503 })) as typeof fetch;

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const init: RequestInit = { method, headers: { ...AUTH, ...headers } };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    (init.headers as Record<string, string>)["content-type"] = "application/json";
  }
  const res = await app.request(path, init, env, ctx().ctx);
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, json: text ? JSON.parse(text) : null };
}

let usps: Shipment, ups: Shipment, amazon: Shipment;

before(async () => {
  await prepare(env);
  usps = await createShipment(db, OWNER, { title: "Lamp", carrier: "usps", trackingNumber: "9200190111222333444557", status: "in_transit", createdVia: "email" });
  ups = await createShipment(db, OWNER, { title: "Rug", carrier: "ups", trackingNumber: "1Z999AA10123456784", status: "in_transit", createdVia: "email" });
  amazon = await createShipment(db, OWNER, { title: "Drill bits", merchant: "Amazon.com", orderNumber: "111-0000000-0000001", createdVia: "email" });
  shim.sqlite.prepare("UPDATE shipments SET aggregator = 'web', next_poll_at = NULL WHERE user_id = ?").run(OWNER);
});

const unclaim = () => shim.sqlite.exec("UPDATE shipments SET client_claim_until = NULL");

test("status says the server has the page routes", async () => {
  const r = await call("GET", "/api/status");
  assert.equal(r.status, 200);
  assert.ok(r.json.features.includes("pages"));
});

test("profiles come with an ETag, and an unchanged set is a 304", async () => {
  const r = await call("GET", "/api/client/profiles");
  assert.equal(r.status, 200);
  const tag = r.headers.get("ETag")!;
  assert.match(tag, /^"p-/);
  assert.deepEqual(r.json.profiles.map((p: { id: string }) => p.id), ["amazon-tracker", "amazon-order", "usps", "ups", "fedex"]);
  const again = await call("GET", "/api/client/profiles", undefined, { "If-None-Match": tag });
  assert.equal(again.status, 304);
  assert.equal(again.text, "");
});

test("one queue for both kinds; Amazon only when the device says it's signed in", async () => {
  unclaim();
  const carriersOnly = await call("GET", "/api/client/pages/queue");
  assert.deepEqual(carriersOnly.json.jobs.map((j: { id: string }) => j.id).sort(), [usps.id, ups.id].sort());
  assert.equal(carriersOnly.json.jobs.find((j: { id: string }) => j.id === usps.id).profile, "usps");

  unclaim();
  const both = await call("GET", "/api/client/pages/queue?amazon=1");
  const a = both.json.jobs.find((j: { kind: string }) => j.kind === "amazon");
  assert.equal(a.id, amazon.id);
  assert.equal(a.profile, "amazon-order");
  assert.equal(a.url, "https://www.amazon.com/your-orders/order-details?orderID=111-0000000-0000001");

  unclaim();
  const amazonOnly = await call("GET", "/api/client/pages/queue?amazon=1&carriers=0");
  assert.deepEqual(amazonOnly.json.jobs.map((j: { id: string }) => j.id), [amazon.id]);
});

test("old and new queues share claims: a package goes to one device", async () => {
  unclaim();
  const fresh = await call("GET", "/api/client/pages/queue?amazon=1");
  assert.equal(fresh.json.jobs.length, 3);
  // An old app asking now gets nothing that's taken.
  assert.deepEqual((await call("GET", "/api/client/web/queue")).json.items, []);
  assert.deepEqual((await call("GET", "/api/client/amazon/queue")).json.items, []);

  // And the other way round.
  unclaim();
  assert.equal((await call("GET", "/api/client/web/queue")).json.items.length, 2);
  assert.equal((await call("GET", "/api/client/amazon/queue")).json.items.length, 1);
  assert.deepEqual((await call("GET", "/api/client/pages/queue?amazon=1")).json.jobs, []);
});

test("routes in use are recorded, for retiring the old ones later", async () => {
  for (const r of ["pages/queue", "web/queue", "amazon/queue"]) assert.equal((await getClientState(db, OWNER, `route:${r}`))?.value, "used", r);
});

test("a carrier page read goes through the carrier's parser", async () => {
  const r = await call("POST", `/api/shipments/${usps.id}/page-read`, {
    profile: "usps", version: 1, url: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9200190111222333444557",
    fields: { eta: "THURSDAY 3 December 2026 by 9:00pm" },
    rows: [
      { status: "On the Way", detail: "Arrived at USPS Facility", location: "PITTSBURGH PA DISTRIBUTION CENTER", date: "December 2, 2026 2:34 AM" },
      { status: null, detail: "Accepted at USPS Facility", location: "EDISON, NJ 08817", date: "December 1, 2026 4:25 PM" },
    ],
  });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.wall, null);
  const s = (await getShipment(db, OWNER, usps.id))!;
  assert.equal(s.eta_date, "2026-12-03");
  assert.ok(s.client_checked_at);
  const n = shim.rows("SELECT COUNT(*) AS n FROM events WHERE shipment_id = ?", usps.id)[0]!.n;
  assert.equal(n, 2);
});

test("a robot check stops the run and pauses the carrier queue", async () => {
  const r = await call("POST", `/api/shipments/${ups.id}/page-read`, { profile: "ups", version: 1, url: "https://www.ups.com/track?tracknum=1Z999AA10123456784", wall: "challenge" });
  assert.equal(r.json.stop, true);
  assert.equal(r.json.wall, "challenge");
  unclaim();
  const q = await call("GET", "/api/client/pages/queue");
  assert.ok(q.json.carriers_paused_until);
  assert.deepEqual(q.json.jobs, []);
  shim.sqlite.exec("DELETE FROM client_state WHERE key = 'web'");
});

test("an Amazon order page plus its box's page update the package", async () => {
  const r = await call("POST", `/api/shipments/${amazon.id}/page-read`, {
    tz: "America/New_York",
    reads: [
      { profile: "amazon-order", version: 1, url: "https://www.amazon.com/your-orders/order-details?orderID=111-0000000-0000001",
        items: [{ name: "Titanium Drill Bit Set, 21-Piece", asin: "B000000001", image: null }],
        links: { trackLink: "https://www.amazon.com/progress-tracker/package?orderId=111-0000000-0000001&shipmentId=Abc" } },
      { profile: "amazon-tracker", version: 1, url: "https://www.amazon.com/progress-tracker/package?orderId=111-0000000-0000001&shipmentId=Abc",
        fields: { primary: "Out for delivery" } },
    ],
  });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.items, 1);
  const s = (await getShipment(db, OWNER, amazon.id))!;
  assert.equal(s.status, "out_for_delivery");
  assert.match(s.items ?? "", /Drill Bit Set/);
});

test("Amazon walls: signed out stops the run and is recorded", async () => {
  const r = await call("POST", `/api/shipments/${amazon.id}/page-read`, { profile: "amazon-order", version: 1, url: "https://www.amazon.com/ap/signin", wall: "signed_out" });
  assert.equal(r.json.stop, true);
  assert.equal(r.json.wall, "signed_out");
  assert.equal((await getClientState(db, OWNER, "amazon"))?.value, "signed_out");
});

test("bad reads are refused", async () => {
  assert.equal((await call("POST", `/api/shipments/${usps.id}/page-read`, { nope: 1 })).status, 400);
  assert.equal((await call("POST", `/api/shipments/${usps.id}/page-read`, { profile: "nope", version: 1, url: "https://x.example" })).status, 400);
  assert.equal((await call("POST", `/api/shipments/does-not-exist/page-read`, { profile: "usps", version: 1, url: "https://tools.usps.com/" })).status, 404);
});
