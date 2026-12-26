// Correcting a tracking number: nothing learned from the old number may stay, and 17TRACK has to
// be told about the new one. Before, a corrected package kept the old one's "delivered".
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { ctx, d1 } from "./helpers/d1.ts";
import { app } from "../src/worker/api.ts";
import { ensureSchema } from "../src/worker/migrate.ts";
import type { EventRow, Shipment } from "../src/worker/db.ts";
import type { Env } from "../src/worker/env.ts";

const OLD = "1Z999AA10123456784", NEW = "1Z12345E0205271688";
const realFetch = globalThis.fetch;
let calls: string[];
beforeEach(() => {
  calls = [];
  const registered = new Set<string>();
  // 17TRACK: the old number was delivered, the new one is moving. Each must be registered first.
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).split("/").pop()!;
    const n = (JSON.parse(String(init?.body)) as { number: string }[])[0]!.number;
    calls.push(`${path} ${n}`);
    if (path === "register") {
      registered.add(n);
      return Response.json({ code: 0, data: { accepted: [{ number: n }], rejected: [] } });
    }
    if (!registered.has(n)) return Response.json({ code: 0, data: { accepted: [], rejected: [{ number: n, error: { code: -18019902, message: "not registered yet" } }] } });
    const e = n === OLD
      ? { time_iso: "2026-12-20T10:00:00-05:00", description: "Delivered", sub_status: "Delivered_Other" }
      : { time_iso: "2026-12-19T10:00:00-05:00", description: "Arrived at Facility", sub_status: "InTransit_Arrival" };
    const track_info = { latest_status: { status: n === OLD ? "Delivered" : "InTransit" }, latest_event: e, tracking: { providers: [{ events: [e] }] } };
    return Response.json({ code: 0, data: { accepted: [{ number: n, track_info }], rejected: [] } });
  }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; });

const { shim, db } = d1(); // one for the file: the schema is set up once per process
async function server() {
  await ensureSchema(db);
  shim.sqlite.exec("DELETE FROM events; DELETE FROM shipments; DELETE FROM client_state");
  const env = { DB: db, APP_PASSWORD: "test-pass", SEVENTEEN_TRACK_KEY: "k" } as Env;
  const x = ctx();
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, { method, headers: { Authorization: "Basic " + btoa("x:test-pass"), "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }, env, x.ctx);
    await x.settle();
    return { status: res.status, body: (await res.json()) as unknown };
  };
  const add = async (number: string) => ((await call("POST", "/api/shipments", { tracking_number: number, title: "Lamp" })).body as { shipment: Shipment }).shipment;
  const edit = async (id: string, patch: object) => (await call("PATCH", `/api/shipments/${id}`, patch)).body as Shipment;
  const history = async (id: string) => ((await call("GET", `/api/shipments/${id}`)).body as { events: EventRow[] }).events.map((e) => e.description);
  return { shim, add, edit, history };
}

test("a corrected number is registered and shows only its own tracking", async () => {
  const { add, edit, history } = await server();
  const wrong = await add(OLD);
  assert.equal(wrong.status, "delivered");
  calls = [];
  const fixed = await edit(wrong.id, { tracking_number: NEW });
  assert.deepEqual(calls, [`register ${NEW}`, `gettrackinfo ${NEW}`]);
  assert.equal(fixed.status, "in_transit");
  assert.equal(fixed.delivered_at, null);
  assert.equal(fixed.last_poll_error, null);
  assert.deepEqual(await history(wrong.id), ["Arrived at Facility"]);
});

test("what emails said stays, apart from delivered; other edits restart nothing", async () => {
  const { shim, add, edit } = await server();
  const s = await add(OLD);
  const ev = (ts: string, status: string, source: string) =>
    shim.sqlite.prepare("INSERT INTO events (shipment_id, timestamp, status, description, source) VALUES (?,?,?,?,?)").run(s.id, ts, status, `${source} ${status}`, source);
  ev("2026-12-18T10:00:00Z", "out_for_delivery", "email");
  ev("2026-12-20T10:00:00Z", "delivered", "email");
  shim.sqlite.prepare("UPDATE shipments SET eta_date = '2026-12-24', eta_source = 'manual' WHERE id = ?").run(s.id);
  calls = [];
  assert.equal((await edit(s.id, { title: "Desk lamp" })).status, "delivered");
  assert.equal((await edit(s.id, { tracking_number: OLD, carrier: "ups" })).status, "delivered");
  assert.deepEqual(calls, []);
  globalThis.fetch = (async () => { throw new Error("offline"); }) as typeof fetch;
  const fixed = await edit(s.id, { tracking_number: NEW });
  assert.equal(fixed.status, "out_for_delivery");
  assert.equal(fixed.delivered_at, null);
  assert.equal(fixed.eta_date, "2026-12-24");
  assert.ok(fixed.next_poll_at, "looked up again later");
});

test("an archived package keeps its history when its number changes", async () => {
  const { shim, add, edit, history } = await server();
  const s = await add(OLD);
  shim.sqlite.prepare("UPDATE shipments SET archived_at = '2026-12-21T00:00:00Z' WHERE id = ?").run(s.id);
  const fixed = await edit(s.id, { tracking_number: NEW });
  assert.equal(fixed.status, "delivered");
  assert.deepEqual(await history(s.id), ["Delivered"]);
  // Back in the list, the new number would have to be registered.
  assert.equal(fixed.aggregator, null);
});

test("a changed number to a carrier Inbound can't track isn't looked up", async () => {
  const { add, edit } = await server();
  const s = await add(OLD);
  calls = [];
  const fixed = await edit(s.id, { tracking_number: "4580194702", carrier: "other", carrier_name: "DHL" });
  assert.equal(fixed.status, "unknown");
  assert.equal(fixed.next_poll_at, null);
  assert.deepEqual(calls, []);
});
