// A UPS package 17TRACK follows, which the apps also read from ups.com. UPS's page said "On the Way:
// Delayed" and 17TRACK "in transit" for the same scan, so the package flipped at every check and
// sent the same "Due to weather…" notification each time (December 28).
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { d1 } from "./helpers/d1.ts";
import { mapTrackInfo } from "../src/carriers/seventeentrack.ts";
import { readUpsPage } from "../src/carriers/web-read.ts";
import { applyTracking, applyWebRead, createShipment, getShipment, OWNER, setAggregator } from "../src/worker/db.ts";
import { ensureSchema } from "../src/worker/migrate.ts";
import { notifyChanges, saveDevice } from "../src/worker/notify.ts";
import type { Env } from "../src/worker/env.ts";

const N = "1Z999AA10123456784";
const WEATHER = "Due to weather, your package is delayed by one business day.";
const { shim, db } = d1();
const env = { DB: db, RELAY_URL: "https://relay.test" } as Env;
const realFetch = globalThis.fetch;
let sent: string[];
let id: string;

beforeEach(async () => {
  await ensureSchema(db);
  shim.sqlite.exec("DELETE FROM events; DELETE FROM shipments; DELETE FROM notify_state; DELETE FROM pending_notifications; DELETE FROM devices");
  sent = [];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    sent.push((JSON.parse(String(init?.body)) as { body: string }).body);
    return Response.json({ ok: true });
  }) as typeof fetch;
  await saveDevice(db, OWNER, "handle-0123456789-0123456789", "phone", {
    events: ["shipped", "outForDelivery", "delivered", "problem", "dateChanged"], known: null, outgoing: true, combine: true, quiet: null, timeZone: "America/New_York",
  });
  const s = await createShipment(db, OWNER, { title: "Lamp", carrier: "ups", trackingNumber: N, status: "in_transit", createdVia: "email" });
  id = s.id;
  await setAggregator(db, s, "17track");
  await notifyChanges(env);
  sent = [];
});
afterEach(() => { globalThis.fetch = realFetch; });

const get = async () => (await getShipment(db, OWNER, id))!;
type Scan = [iso: string, description: string, sub: string];
const WEATHER_SCAN: Scan = ["2026-12-28T02:02:00-05:00", WEATHER, "InTransit_Other"];

async function seventeen(status: string, eta: string, scans: Scan[]) {
  const events = scans.map(([time_iso, description, sub_status]) => ({ time_iso, description, sub_status }));
  const r = mapTrackInfo("ups", N, { track_info: { latest_status: { status }, latest_event: events[0], time_metrics: { estimated_delivery_date: { from: eta } }, tracking: { providers: [{ events }] } } })!;
  await applyTracking(db, await get(), r, null);
  await notifyChanges(env);
}
async function page() {
  const r = readUpsPage(N, {
    headline: "On the Way: Delayed", eta: "Estimated delivery Wednesday, December 30 , 2:30 P.M. - 5:30 P.M.",
    steps: [{ status: "On the Way", detail: WEATHER, date: "12/28/2026 2:02 A.M." }, { detail: "Arrived at Facility", location: "Pittsburgh, PA, United States", date: "12/25/2026 1:35 A.M." }],
  }, new Date("2026-12-28T12:00:00Z"));
  assert.ok("result" in r);
  await applyWebRead(db, await get(), r.result);
  await notifyChanges(env);
}

test("a delay is notified once, however often both sources are checked", async () => {
  for (let i = 0; i < 4; i++) {
    await seventeen("InTransit", "2026-12-29", [WEATHER_SCAN]);
    await page();
  }
  assert.deepEqual(sent.filter((b) => b === WEATHER), [WEATHER]);
  assert.equal(sent.length, 1);
  const s = await get();
  assert.equal(s.status, "exception");
  assert.equal(s.eta_date, "2026-12-30");
});

test("the page fills in a scan 17TRACK has with seconds", async () => {
  await seventeen("InTransit", "2026-12-29", [["2026-12-28T02:02:20-05:00", WEATHER, "InTransit_Other"]]);
  await page();
  assert.equal((await get()).status, "exception");
});

test("17TRACK still moves it on: a new scan, or delivered", async () => {
  await page();
  await seventeen("InTransit", "2026-12-30", [["2026-12-29T04:10:00-05:00", "Departed from Facility", "InTransit_Departure"], WEATHER_SCAN]);
  assert.equal((await get()).status, "in_transit");
  await page(); // behind now: changes nothing
  assert.equal((await get()).status, "in_transit");
  await seventeen("Delivered", "2026-12-30", [["2026-12-30T15:00:00-05:00", "Delivered", "Delivered_Other"], WEATHER_SCAN]);
  assert.equal((await get()).status, "delivered");
});
