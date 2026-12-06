// Keeping people apart. A second person's packages, emails, settings, devices and state are
// seeded next to the owner's; then every API route is called as the owner. Nothing of the other
// person's may come back, and nothing of theirs may change. A route added without a case here
// fails the test.
import assert from "node:assert/strict";
import { test, before } from "node:test";
import { d1, ctx } from "./helpers/d1.ts";
import { app } from "../src/worker/api.ts";
import { prepare } from "../src/worker/settings.ts";
import {
  asUid,
  createShipment,
  getShipment,
  listShipments,
  findByTracking,
  logEmail,
  recordAiUsage,
  setClientState,
  OWNER,
  type Shipment,
} from "../src/worker/db.ts";
import type { Env } from "../src/worker/env.ts";

const { shim, db } = d1();
const PASSWORD = "owner-test-password";
const env = { DB: db, APP_PASSWORD: PASSWORD, RELAY_URL: "http://relay.invalid", TIMEZONE: "America/New_York" } as Env;
const B = asUid(2);
/** Text that appears only in the other person's rows. */
const SECRET = "ZZ-OTHER-PERSON";
const B_NUMBER = "1Z999AA10123456784";
const B_HANDLE = "handle-of-the-other-persons-phone-0123456789";
let theirs: Shipment;
let theirAmazon: Shipment;
let mine: Shipment;

// Carriers, 17TRACK and the relay are never reached; any call fails fast.
const relayCalls: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith("http://relay.invalid")) relayCalls.push(String(init?.body ?? ""));
  return new Response(JSON.stringify({ error: "offline in tests" }), { status: 503 });
}) as typeof fetch;

/** Every row that belongs to the other person, to compare before and after. */
function snapshot() {
  const tables = ["shipments", "emails", "devices", "ai_usage", "settings", "client_state", "notify_state"];
  const out: Record<string, unknown> = {};
  for (const t of tables) out[t] = shim.rows(`SELECT * FROM ${t} WHERE user_id = 2 ORDER BY rowid`);
  out.events = shim.rows("SELECT * FROM events WHERE shipment_id IN (SELECT id FROM shipments WHERE user_id = 2) ORDER BY rowid");
  return JSON.stringify(out);
}

before(async () => {
  await prepare(env);
  shim.sqlite.exec("INSERT INTO users (id, name, created_at) VALUES (2, 'Other', '2026-12-06T00:00:00Z')");
  mine = await createShipment(db, OWNER, { title: "Owner's package", createdVia: "app" });
  theirs = await createShipment(db, B, {
    title: `${SECRET} lamp`,
    carrier: "ups",
    trackingNumber: B_NUMBER,
    merchant: `${SECRET} store`,
    orderNumber: "111-0000000-0000001",
    status: "in_transit",
    etaDate: "2026-12-10",
    createdVia: "email",
    sourceEmailId: "email-b",
  });
  theirAmazon = await createShipment(db, B, { title: `${SECRET} amazon`, merchant: "Amazon.com", orderNumber: "111-0000000-0000002", createdVia: "email" });
  // Nothing due, so the owner's "poll everyone" tool leaves them alone.
  shim.sqlite.exec("UPDATE shipments SET next_poll_at = NULL, aggregator = 'web' WHERE user_id = 2");
  shim.sqlite.exec(`INSERT INTO events (shipment_id, timestamp, status, description, source) VALUES ('${theirs.id}', '2026-12-05T10:00:00Z', 'in_transit', '${SECRET} scan', 'carrier')`);
  shim.sqlite.exec("INSERT INTO shipments (user_id, id, title, status, direction, created_via, created_at, updated_at, archived_at, delivered_at) VALUES (2, 'b-archived', '" + SECRET + " old', 'delivered', 'inbound', 'email', '2025-01-01', '2025-01-01', '2025-01-05', '2025-01-04')");
  await logEmail(db, B, { id: "email-b", envelopeFrom: "other+caf_x@gmail.com", fromHeader: `${SECRET} <s@example.com>`, subject: `${SECRET} shipped`, textBody: SECRET, outcome: "created", messageId: "msg-b" });
  await recordAiUsage(db, B, "email", { model: "m", inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 9.99 });
  await setClientState(db, B, "amazon", "signed_out", SECRET);
  await setClientState(db, B, "key:fedex", "rejected", SECRET);
  shim.sqlite.exec(`INSERT INTO settings (user_id, key, value, updated_at) VALUES (2, 'OWNER_NAME', '${SECRET}', '2026-12-06'), (2, 'FORWARDER', 'other@example.com', '2026-12-06')`);
  shim.sqlite.exec(`INSERT INTO devices (user_id, handle, name, prefs, created_at, updated_at) VALUES (2, '${B_HANDLE}', '${SECRET} phone', '{"events":["delivered","pickup","delay","out_for_delivery","problem","amazon","service"],"outgoing":true,"combine":false,"quiet":null,"timeZone":"America/New_York"}', '2026-12-06', '2026-12-06')`);
  // Already notified of their current state, so nothing about them is news.
  shim.sqlite.exec("INSERT INTO notify_state (user_id, key, status, eta_date) SELECT user_id, id, status, eta_date FROM shipments WHERE user_id = 2");
  shim.sqlite.exec("INSERT INTO notify_state (user_id, key, status) SELECT user_id, 'client:' || key, value FROM client_state WHERE user_id = 2");
});

const auth = { Authorization: "Basic " + btoa("x:" + PASSWORD) };

async function call(method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
  const c = ctx();
  const init: RequestInit = { method, headers: { ...auth, ...extra } };
  if (body !== undefined) {
    init.body = typeof body === "string" ? body : JSON.stringify(body);
    (init.headers as Record<string, string>)["content-type"] = "application/json";
  }
  const res = await app.request(path, init, env, c.ctx);
  const text = await res.text();
  await c.settle();
  return { status: res.status, text };
}

const EML = `From: UPS <mcinfo@ups.com>\r\nTo: owner@example.com\r\nSubject: Your package\r\nMessage-ID: <owner-1@example.com>\r\n\r\nTracking number ${B_NUMBER}\r\n`;

/**
 * Every route, called as the owner. `theirs: true` aims it at the other person's package; those
 * must answer 404. The path uses :id for the other person's package and :mine for the owner's.
 */
const CASES: Record<string, { body?: unknown; theirs?: boolean; mine?: boolean; headers?: Record<string, string>; idempotent?: boolean }> = {
  "GET /health": {},
  "GET /login": {},
  "POST /login": { body: "password=wrong" , headers: { "content-type": "application/x-www-form-urlencoded" } },
  "POST /logout": {},
  "POST /api/gmail": { body: EML, headers: { "x-inbound-key": "wrong" } },
  "GET /": {},
  "GET /api/shipments": {},
  "GET /api/shipments/:id": { theirs: true },
  "GET /api/detect": {},
  // Same number as theirs: the owner can track it too, as their own package.
  "POST /api/shipments": { body: { tracking_number: B_NUMBER, title: "Owner's copy" } },
  "PATCH /api/shipments/:id": { theirs: true, body: { title: "hijacked" } },
  "POST /api/import": { body: "{}" },
  "POST /api/shipments/:id/delivered": { theirs: true },
  "POST /api/shipments/:id/archive": { theirs: true },
  "POST /api/shipments/:id/refresh": { theirs: true },
  // Deleting is idempotent (204 for a package that isn't there); the snapshot shows theirs stays.
  "DELETE /api/shipments/:id": { theirs: true, idempotent: true },
  "POST /api/poll": {},
  "GET /api/history": {},
  "GET /api/dashboard": {},
  "GET /api/client/amazon/queue": {},
  "POST /api/client/amazon/state": { body: { state: "signed_in" } },
  "POST /api/shipments/:id/client-update": { theirs: true, body: { source: "amazon", status: "delivered", title: "hijacked" } },
  "GET /api/client/web/queue": {},
  "POST /api/shipments/:id/web-read": { theirs: true, body: { rows: [] } },
  "GET /api/emails": {},
  "GET /api/status": {},
  "GET /api/settings": {},
  "PUT /api/settings": { body: { owner_name: "Owner", pickup_is_delivered: false } },
  "GET /api/17track/quota": {},
  "GET /api/gmail/script": {},
  "POST /api/ingest": { body: EML },
  "PUT /api/devices": { body: { handle: "owner-device-handle-0123456789", prefs: { events: ["delivered"], outgoing: true, combine: false, quiet: null, timeZone: "America/New_York" } } },
  "POST /api/devices/remove": { body: { handle: B_HANDLE } },
  "POST /api/devices/test": { body: { handle: B_HANDLE } },
};

test("every route has a case", () => {
  const routes = new Set(app.routes.filter((r) => r.method !== "ALL").map((r) => `${r.method} ${r.path}`));
  for (const r of routes) assert.ok(CASES[r], `no isolation case for ${r}: add one to CASES`);
});

test("the owner sees none of another person's data and changes none of it", async () => {
  const before = snapshot();
  for (const [route, c] of Object.entries(CASES)) {
    const [method, pattern] = route.split(" ") as [string, string];
    const path = pattern.replace(":id", c.mine ? mine.id : theirs.id).replace("/api/detect", "/api/detect?n=" + B_NUMBER);
    const r = await call(method, path, c.body, c.headers);
    assert.ok(!r.text.includes(SECRET), `${route} returned the other person's data: ${r.text.slice(0, 300)}`);
    assert.ok(!r.text.includes(theirs.id), `${route} returned the other person's package id`);
    if (c.theirs && !c.idempotent) assert.equal(r.status, 404, `${route} on their package should be 404, got ${r.status}: ${r.text.slice(0, 200)}`);
    // The archived list too.
    if (route === "GET /api/shipments") {
      const archived = await call("GET", "/api/shipments?archived=1");
      assert.ok(!archived.text.includes(SECRET), "archived list leaked");
    }
  }
  assert.equal(snapshot(), before, "a route changed the other person's rows");
  assert.ok(!relayCalls.some((b) => b.includes(B_HANDLE)), "the other person's phone was sent a notification");
});

test("same tracking number: two people, two packages", async () => {
  const owners = await findByTracking(db, OWNER, B_NUMBER);
  const others = await findByTracking(db, B, B_NUMBER);
  assert.ok(owners && others && owners.id !== others.id);
  assert.equal((await getShipment(db, OWNER, others.id)), null);
  assert.ok((await listShipments(db, B)).every((s) => s.user_id === B));
});

test("the other person's own view is theirs alone", async () => {
  const list = await listShipments(db, B);
  assert.ok(list.length >= 2);
  assert.ok(list.every((s) => s.title.startsWith(SECRET)));
  assert.ok(theirAmazon);
});
