// Keeping people apart. Two people's packages, emails, settings, devices and state sit side by
// side; then every API route is called as each of them, aimed at the other's things. Nothing of
// the other person's may come back, and nothing of theirs may change. A route added without a
// case here fails the test.
import assert from "node:assert/strict";
import { test, before } from "node:test";
import { d1, ctx } from "./helpers/d1.ts";
import { app } from "../src/worker/api.ts";
import { prepare } from "../src/worker/settings.ts";
import { asUid, createShipment, getShipment, listShipments, findByTracking, logEmail, recordAiUsage, setClientState, OWNER, type Shipment, type Uid } from "../src/worker/db.ts";
import { addPerson, createInvite, setPassword, startSession } from "../src/worker/people.ts";
import type { Env } from "../src/worker/env.ts";

const { shim, db } = d1();
const PASSWORD = "owner-test-password";
const env = { DB: db, APP_PASSWORD: PASSWORD, RELAY_URL: "http://relay.invalid", TIMEZONE: "America/New_York" } as Env;

interface Side {
  uid: Uid;
  /** Text that appears only in this person's rows. */
  marker: string;
  number: string;
  handle: string;
  pkg?: Shipment;
  headers: Record<string, string>;
}
const owner: Side = { uid: OWNER, marker: "ZZ-OWNERS-OWN", number: "1Z999AA10123456784", handle: "handle-of-the-owners-phone-0123456789", headers: { Authorization: "Basic " + btoa("x:" + PASSWORD) } };
const other: Side = { uid: asUid(0), marker: "ZZ-OTHER-PERSON", number: "1Z999AA10123456784", handle: "handle-of-the-other-persons-phone-0123456789", headers: {} };
/** Someone the owner adds, renames and removes during the run, so the other person's row stays put. */
let spare: Uid;

// Carriers, 17TRACK, Claude and the relay are never reached; any call fails fast.
const relayCalls: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith("http://relay.invalid")) relayCalls.push(String(init?.body ?? ""));
  return new Response(JSON.stringify({ error: "offline in tests" }), { status: 503 });
}) as typeof fetch;

/** Every row that belongs to one person, to compare before and after. */
function snapshot(uid: Uid) {
  const tables = ["shipments", "emails", "devices", "ai_usage", "settings", "client_state", "notify_state", "sessions", "invites"];
  const out: Record<string, unknown> = {};
  for (const t of tables) out[t] = shim.rows(`SELECT * FROM ${t} WHERE user_id = ? ORDER BY rowid`, uid);
  out.events = shim.rows("SELECT * FROM events WHERE shipment_id IN (SELECT id FROM shipments WHERE user_id = ?) ORDER BY rowid", uid);
  out.user = shim.rows("SELECT id, name, apple_sub, ingest_address, password_hash, disabled_at FROM users WHERE id = ?", uid);
  return JSON.stringify(out);
}

async function seed(s: Side) {
  const u = s.uid, m = s.marker;
  s.pkg = await createShipment(db, u, {
    title: `${m} lamp`, carrier: "ups", trackingNumber: s.number, merchant: `${m} store`, orderNumber: `111-0000000-000000${u}`,
    status: "in_transit", etaDate: "2026-12-10", createdVia: "email", sourceEmailId: `email-${u}`,
  });
  await createShipment(db, u, { title: `${m} amazon`, merchant: "Amazon.com", orderNumber: `111-0000000-100000${u}`, createdVia: "email" });
  shim.sqlite.prepare(`INSERT INTO events (shipment_id, timestamp, status, description, source) VALUES (?, '2026-12-05T10:00:00Z', 'in_transit', ?, 'carrier')`).run(s.pkg.id, `${m} scan`);
  shim.sqlite.prepare(`INSERT INTO shipments (user_id, id, title, status, direction, created_via, created_at, updated_at, archived_at, delivered_at) VALUES (?, ?, ?, 'delivered', 'inbound', 'email', '2025-01-01', '2025-01-01', '2025-01-05', '2025-01-04')`).run(u, `archived-${u}`, `${m} old`);
  await logEmail(db, u, { id: `email-${u}`, envelopeFrom: "x+caf_y@gmail.com", fromHeader: `${m} <s@example.com>`, subject: `${m} shipped`, textBody: m, outcome: "created", messageId: `msg-${u}` });
  await recordAiUsage(db, u, "email", { model: "m", inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 9.99 });
  await setClientState(db, u, "amazon", "signed_out", m);
  await setClientState(db, u, "key:fedex", "rejected", m);
  shim.sqlite.prepare(`INSERT INTO settings (user_id, key, value, updated_at) VALUES (?, 'OWNER_NAME', ?, '2026-12-06'), (?, 'FORWARDER', 'someone@example.com', '2026-12-06')`).run(u, m, u);
  shim.sqlite.prepare(`INSERT INTO devices (user_id, handle, name, prefs, created_at, updated_at) VALUES (?, ?, ?, '{"events":["delivered","pickup","delay","out_for_delivery","problem","amazon","service"],"outgoing":true,"combine":false,"quiet":null,"timeZone":"America/New_York"}', '2026-12-06', '2026-12-06')`).run(u, s.handle, `${m} phone`);
  await startSession(db, u, `${m} iPad`);
  // Nothing due, so the owner's "poll everyone" tool leaves the packages alone.
  shim.sqlite.prepare("UPDATE shipments SET next_poll_at = NULL, aggregator = 'web' WHERE user_id = ?").run(u);
  // Already notified of their current state, so nothing about them is news.
  shim.sqlite.prepare("INSERT INTO notify_state (user_id, key, status, eta_date) SELECT user_id, id, status, eta_date FROM shipments WHERE user_id = ?").run(u);
  shim.sqlite.prepare("INSERT INTO notify_state (user_id, key, status) SELECT user_id, 'client:' || key, value FROM client_state WHERE user_id = ?").run(u);
}

before(async () => {
  await prepare(env);
  shim.sqlite.exec("INSERT INTO settings (user_id, key, value, updated_at) VALUES (1, 'INGEST_ADDRESS', 'owner@track.example.com', '2026-12-06')");
  const p = await addPerson(db, "Other Person", "track.example.com");
  other.uid = p.id;
  const pw = (await setPassword(db, p.id, true))!;
  other.headers = { Authorization: "Basic " + btoa("x:" + pw) };
  await createInvite(db, p.id);
  spare = (await addPerson(db, "Spare", "track.example.com")).id;
  await seed(owner);
  await seed(other);
});

async function call(who: Side, method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
  const c = ctx();
  const init: RequestInit = { method, headers: { ...who.headers, ...extra } };
  if (body !== undefined) {
    init.body = typeof body === "string" ? body : JSON.stringify(body);
    if (!extra["content-type"]) (init.headers as Record<string, string>)["content-type"] = "application/json";
  }
  const res = await app.request(path, init, env, c.ctx);
  const text = await res.text();
  await c.settle();
  return { status: res.status, text };
}

const eml = (n: string) => `From: UPS <mcinfo@ups.com>\r\nTo: x@example.com\r\nSubject: Your package\r\nMessage-ID: <${n}@example.com>\r\n\r\nTracking number ${n}\r\n`;

type Case = { body?: unknown; theirs?: boolean; headers?: Record<string, string>; idempotent?: boolean; ownerOnly?: boolean };
/**
 * Every route. `theirs: true` aims it at the other person's package (:id), which must answer 404.
 * `ownerOnly` routes answer 404 to anyone else; the owner's run aims them at a spare person.
 * `{theirHandle}` in a body is replaced with the other person's device handle.
 */
const CASES: Record<string, Case> = {
  "GET /health": {},
  "GET /login": {},
  "POST /login": { body: "password=wrong", headers: { "content-type": "application/x-www-form-urlencoded" } },
  "POST /logout": {},
  "POST /api/gmail": { body: eml("1Z999AA10000000001"), headers: { "x-inbound-key": "2.wrong" } },
  "GET /": { ownerOnly: true },
  "GET /api/auth/invite": {},
  "POST /api/auth/apple": { body: { identity_token: "not.a.token", nonce: "n" } },
  "GET /api/me": {},
  "POST /api/auth/token": { body: { label: "test" } },
  "GET /api/auth/sessions": {},
  "DELETE /api/auth/sessions/:id": { idempotent: true },
  "POST /api/auth/logout": {},
  "GET /api/users": { ownerOnly: true },
  "POST /api/users": { ownerOnly: true, body: { name: "New Person" } },
  "PATCH /api/users/:id": { ownerOnly: true, body: { name: "Renamed" } },
  "POST /api/users/:id/password": { ownerOnly: true, body: { on: true } },
  "POST /api/users/:id/invite": { ownerOnly: true },
  "POST /api/users/:id/remove": { ownerOnly: true },
  "POST /api/users/:id/restore": { ownerOnly: true },
  "GET /api/shipments": {},
  "GET /api/shipments/:id": { theirs: true },
  "GET /api/detect": {},
  // Same number as theirs: anyone can track it too, as their own package.
  "POST /api/shipments": { body: { tracking_number: "1Z999AA10123456784", title: "My copy" } },
  "PATCH /api/shipments/:id": { theirs: true, body: { title: "hijacked" } },
  "POST /api/import": { body: "{}" },
  "POST /api/shipments/:id/delivered": { theirs: true },
  "POST /api/shipments/:id/archive": { theirs: true },
  "POST /api/shipments/:id/refresh": { theirs: true },
  // Deleting is idempotent (204 for a package that isn't there); the snapshot shows theirs stays.
  "DELETE /api/shipments/:id": { theirs: true, idempotent: true },
  "POST /api/poll": { ownerOnly: true },
  "GET /api/history": {},
  "GET /api/dashboard": {},
  "GET /api/client/amazon/queue": {},
  "POST /api/client/amazon/state": { body: { state: "signed_in" } },
  "POST /api/shipments/:id/client-update": { theirs: true, body: { source: "amazon", status: "delivered", title: "hijacked" } },
  "GET /api/client/web/queue": {},
  "POST /api/shipments/:id/web-read": { theirs: true, body: { rows: [] } },
  "GET /api/client/profiles": {},
  "GET /api/client/pages/queue": {},
  "POST /api/shipments/:id/page-read": { theirs: true, body: { profile: "amazon-tracker", version: 1, url: "https://www.amazon.com/progress-tracker/package?orderId=1&shipmentId=x", fields: { primary: "Delivered today" } } },
  "GET /api/emails": {},
  "GET /api/status": {},
  "GET /api/settings": {},
  "PUT /api/settings": { body: { owner_name: "Me", pickup_is_delivered: false } },
  "GET /api/17track/quota": {},
  "GET /api/gmail/script": {},
  "POST /api/ingest": { body: eml("1Z999AA10000000002") },
  "PUT /api/devices": { body: { handle: "{myNewHandle}", prefs: { events: ["delivered"], outgoing: true, combine: false, quiet: null, timeZone: "America/New_York" } } },
  "POST /api/devices/remove": { body: { handle: "{theirHandle}" } },
  "POST /api/devices/test": { body: { handle: "{theirHandle}" } },
};

test("every route has a case", () => {
  const routes = new Set(app.routes.filter((r) => r.method !== "ALL").map((r) => `${r.method} ${r.path}`));
  for (const r of routes) assert.ok(CASES[r], `no isolation case for ${r}: add one to CASES`);
});

/** Calls every route as `me`, aimed at `them`, and checks nothing of theirs leaks or changes. */
async function runAs(me: Side, them: Side) {
  const before = snapshot(them.uid);
  const theirSession = shim.rows("SELECT substr(token_hash, 1, 12) AS id FROM sessions WHERE user_id = ?", them.uid)[0]!.id as string;
  relayCalls.length = 0;
  for (const [route, c] of Object.entries(CASES)) {
    const [method, pattern] = route.split(" ") as [string, string];
    const path = pattern
      .replace("sessions/:id", "sessions/" + theirSession)
      .replace("users/:id", "users/" + (me.uid === OWNER ? spare : them.uid))
      .replace(":id", them.pkg!.id)
      .replace("/api/detect", "/api/detect?n=" + them.number);
    const body = typeof c.body === "object" ? JSON.parse(JSON.stringify(c.body).replace("{theirHandle}", them.handle).replace("{myNewHandle}", `new-handle-of-${me.uid}-0123456789abcdef`)) : c.body;
    const r = await call(me, method, path, body, c.headers);
    const label = `as ${me.uid === OWNER ? "the owner" : "someone else"}: ${route}`;
    assert.ok(!r.text.includes(them.marker), `${label} returned the other person's data: ${r.text.slice(0, 300)}`);
    assert.ok(!r.text.includes(them.pkg!.id), `${label} returned the other person's package id`);
    assert.ok(!r.text.includes(them.handle), `${label} returned the other person's device`);
    if (c.theirs && !c.idempotent) assert.equal(r.status, 404, `${label} on their package should be 404, got ${r.status}: ${r.text.slice(0, 200)}`);
    if (c.ownerOnly && me.uid !== OWNER) assert.equal(r.status, 404, `${label} is the owner's, should be 404 for anyone else, got ${r.status}`);
    if (route === "GET /api/shipments") {
      const archived = await call(me, "GET", "/api/shipments?archived=1");
      assert.ok(!archived.text.includes(them.marker), `${label}: archived list leaked`);
    }
  }
  assert.equal(snapshot(them.uid), before, `as ${me.uid === OWNER ? "the owner" : "someone else"}: a route changed the other person's rows`);
  assert.ok(!relayCalls.some((b) => b.includes(them.handle)), "the other person's phone was sent a notification");
}

test("the owner sees none of another person's data and changes none of it", async () => {
  await runAs(owner, other);
});

test("someone else sees none of the owner's data and changes none of it", async () => {
  await runAs(other, owner);
});

test("same tracking number: two people, two packages", async () => {
  const a = await findByTracking(db, OWNER, owner.number);
  const b = await findByTracking(db, other.uid, other.number);
  assert.ok(a && b && a.id !== b.id);
  assert.equal(await getShipment(db, OWNER, b.id), null);
  assert.equal(await getShipment(db, other.uid, a.id), null);
  assert.ok((await listShipments(db, other.uid)).every((s) => s.user_id === other.uid));
});

test("someone else's settings: their own name and address, none of the owner's setup", async () => {
  const r = JSON.parse((await call(other, "GET", "/api/settings")).text);
  assert.match(r.values.ingest_address.value, /^other-[a-z0-9]{6}@track\.example\.com$/);
  assert.equal(r.values.ingest_address.locked, true);
  assert.equal(r.shared, undefined);
  const put = await call(other, "PUT", "/api/settings", { ingest_address: "mine@example.com" });
  assert.equal(put.status, 409);
  const share = await call(other, "PUT", "/api/settings", { share: { fedex: false } });
  assert.equal(share.status, 409);
});
