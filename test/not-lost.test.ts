// Emails and notifications survive a short failure: the database while an email is read, the
// relay while a notification is sent. Both used to be dropped without a trace.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { d1 } from "./helpers/d1.ts";
import { createShipment, listShipments, OWNER, updateShipment } from "../src/worker/db.ts";
import { ingestEmail } from "../src/worker/email.ts";
import { ensureSchema } from "../src/worker/migrate.ts";
import { notifyChanges, saveDevice } from "../src/worker/notify.ts";
import type { InboundEmail } from "../src/ingest/parse.ts";
import type { DevicePrefs } from "../src/worker/notify-core.ts";
import type { Env } from "../src/worker/env.ts";

const { shim, db } = d1();
const env = { DB: db, RELAY_URL: "https://relay.test" } as Env;
const HANDLE = "handle-0123456789-0123456789";
const PREFS: DevicePrefs = { events: ["outForDelivery", "delivered", "problem"], known: null, outgoing: false, combine: true, quiet: null, timeZone: "America/New_York" };
const realFetch = globalThis.fetch;
let relay: () => Response;
let sent: string[];

beforeEach(async () => {
  await ensureSchema(db);
  shim.sqlite.exec("DELETE FROM events; DELETE FROM shipments; DELETE FROM emails; DELETE FROM notify_state; DELETE FROM pending_notifications; DELETE FROM devices");
  sent = [];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const res = relay();
    if (res.ok) sent.push((JSON.parse(String(init?.body)) as { title: string }).title);
    return res;
  }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; });

const email: InboundEmail = {
  envelopeFrom: "x@example.com", to: "pkg@example.com", fromAddress: "store@example.com", fromName: "Example Store",
  subject: "Your order has shipped", text: "UPS tracking number 1Z999AA10123456784 and FedEx tracking number 327439719584",
  html: "", receivedAt: new Date("2026-12-01T15:00:00Z"), messageId: "m1@example.com",
};
/** The database, failing the first `times` statements that match. */
function flaky(match: RegExp, times: number): Env {
  let left = times;
  const guarded = {
    prepare: (sql: string) => { if (match.test(sql) && left-- > 0) throw new Error("D1_ERROR: network connection lost"); return shim.prepare(sql); },
    batch: (s: never) => shim.batch(s),
  };
  return { ...env, DB: guarded as unknown as D1Database };
}
const outcomes = () => shim.rows("SELECT outcome FROM emails").map((r) => r.outcome);
const read = (e: Env) => ingestEmail(e, OWNER, email, { skipSenderCheck: true, dedupe: true }, [0, 0]);

test("an email is read when the database fails for a moment, each package once", async () => {
  // The log line is written last, so both packages are already there when it fails.
  const r = await read(flaky(/INSERT INTO emails/, 1));
  assert.equal(r.outcome, "created");
  assert.equal(new Set(r.shipmentIds).size, 2);
  assert.equal((await listShipments(db, OWNER)).length, 2);
  assert.deepEqual(outcomes(), ["created"]);
});

test("an email that can't be read is listed as an error, and can be sent again", async () => {
  const broken = flaky(/INSERT INTO shipments/, 99);
  await assert.rejects(read(broken), /network connection lost/);
  await assert.rejects(read(broken));
  assert.deepEqual(outcomes(), ["error"]);
  assert.match(String(shim.rows("SELECT parse_result FROM emails")[0]!.parse_result), /network connection lost/);
  assert.equal((await read(env)).outcome, "created");
  assert.deepEqual(outcomes(), ["created"]);
  assert.equal((await read(env)).outcome, "duplicate");
});

/** A package the device was told about, that then changes. */
async function changed(title: string, status: string) {
  const s = await createShipment(db, OWNER, { title, status: "in_transit", createdVia: "email" });
  shim.sqlite.prepare("INSERT INTO notify_state (user_id, key, status) VALUES (1, ?, 'in_transit')").run(s.id);
  await updateShipment(db, OWNER, s.id, { status });
}
const waiting = () => shim.rows("SELECT * FROM pending_notifications").length;

test("a notification waits while the relay is down, then is sent once", async () => {
  await saveDevice(db, OWNER, HANDLE, "phone", PREFS);
  await changed("Lamp", "delivered");
  await changed("Chair", "exception");
  relay = () => new Response("{}", { status: 500 });
  assert.equal((await notifyChanges(env)).sent, 0);
  assert.equal(waiting(), 2);
  relay = () => { throw new Error("no route"); };
  assert.equal((await notifyChanges(env)).sent, 0);
  assert.equal(waiting(), 2);
  relay = () => Response.json({ ok: true });
  assert.equal((await notifyChanges(env)).sent, 2);
  assert.deepEqual(sent.sort(), ["Chair", "Lamp"]);
  assert.equal((await notifyChanges(env)).sent, 0);
  assert.equal(waiting(), 0);
});

test("one that goes through isn't sent again when the next fails", async () => {
  await saveDevice(db, OWNER, HANDLE, "phone", PREFS);
  await changed("Lamp", "delivered");
  await changed("Chair", "exception");
  let n = 0;
  relay = () => (n++ ? new Response("{}", { status: 429 }) : Response.json({ ok: true }));
  assert.equal((await notifyChanges(env)).sent, 1);
  relay = () => Response.json({ ok: true });
  assert.equal((await notifyChanges(env)).sent, 1);
  assert.deepEqual(sent.sort(), ["Chair", "Lamp"]);
});

test("a refused notification isn't retried, and none is retried past a day", async () => {
  await saveDevice(db, OWNER, HANDLE, "phone", PREFS);
  await changed("Lamp", "delivered");
  relay = () => Response.json({ error: "unknown handle" }, { status: 400 });
  await notifyChanges(env);
  assert.equal(waiting(), 0);
  await changed("Chair", "delivered");
  relay = () => new Response("{}", { status: 503 });
  await notifyChanges(env);
  assert.equal(waiting(), 1);
  shim.sqlite.prepare("UPDATE pending_notifications SET created_at = ?").run(new Date(Date.now() - 25 * 3600_000).toISOString());
  await notifyChanges(env);
  assert.equal(waiting(), 0);
});
