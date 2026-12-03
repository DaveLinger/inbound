import assert from "node:assert/strict";
import { test } from "node:test";
import { trackingNote, type NoteInput } from "../src/worker/tracking-note.ts";
import { compose, detectService, wants, type DevicePrefs } from "../src/worker/notify-core.ts";
import { shouldWake } from "../src/worker/wake.ts";
import { gmailScript } from "../src/worker/gmail-script.ts";

const NOW = Date.parse("2026-12-03T18:00:00Z");
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();

const pkg = (o: Partial<NoteInput> = {}): NoteInput => ({
  carrier: "usps",
  carrier_name: null,
  tracking_number: "9400100000000000000000",
  status: "in_transit",
  aggregator: null,
  last_polled_at: null,
  last_poll_error: null,
  client_checked_at: null,
  client_error: null,
  carrier_url: null,
  archived_at: null,
  created_at: hoursAgo(48),
  ...o,
});

test("tracking note: carrier API, 17TRACK, and nothing once delivered", () => {
  assert.deepEqual(trackingNote(pkg({ carrier: "fedex", last_polled_at: hoursAgo(1) }), NOW), { text: "Updated by FedEx", at: hoursAgo(1) });
  assert.equal(trackingNote(pkg({ carrier: "ups", aggregator: "17track", last_polled_at: hoursAgo(2) }), NOW)!.text, "Updated by 17TRACK");
  assert.equal(trackingNote(pkg({ status: "delivered" }), NOW), null);
});

test("tracking note: pages read by the apps warn after 12 quiet hours", () => {
  const fresh = trackingNote(pkg({ aggregator: "web", client_checked_at: hoursAgo(2) }), NOW)!;
  assert.equal(fresh.text, "Read from usps.com by the Inbound app");
  assert.equal(fresh.warn, undefined);
  const stale = trackingNote(pkg({ aggregator: "web", client_checked_at: hoursAgo(13) }), NOW)!;
  assert.match(stale.warn!, /Open Inbound on your iPhone or Mac/);
  const never = trackingNote(pkg({ aggregator: "web", created_at: hoursAgo(1) }), NOW)!;
  assert.equal(never.text, "Waiting for the Inbound app to read usps.com");
  assert.equal(never.warn, undefined);
});

test("tracking note: no key and no fallback says what would help", () => {
  const n = trackingNote(pkg({ carrier: "ups", last_poll_error: "UPS API credentials not configured" }), NOW)!;
  assert.equal(n.text, "Updated from emails only");
  assert.match(n.warn!, /Add a UPS or 17TRACK key/);
  assert.equal(trackingNote(pkg({ carrier: null, carrier_name: "DHL", tracking_number: "123" }), NOW)!.text, "Updated from emails only (Inbound can't track DHL)");
  assert.equal(trackingNote(pkg({ tracking_number: null }), NOW)!.text, "No tracking number yet. Updated from emails.");
});

test("service alerts: once per problem, never for an ok", () => {
  assert.equal(detectService("key:ups", "rejected", null, undefined)!.title, "UPS tracking stopped");
  assert.equal(detectService("key:ups", "rejected", null, "rejected"), null);
  assert.equal(detectService("key:ups", "ok", null, "rejected"), null);
  assert.equal(detectService("17track", "out_of_credits", null, "ok")!.title, "17TRACK is out of free credits");
  assert.match(detectService("apps", "stale", "3", "ok")!.detail!, /3 packages haven't been checked in 12 hours/);
  assert.equal(detectService("wake", "sent", "2", undefined), null);
});

test("service alerts reach any device with notifications on, alone", () => {
  const prefs: DevicePrefs = { events: ["delivered"], outgoing: false, combine: true, quiet: null, timeZone: "UTC" };
  const e = detectService("17track", "out_of_credits", null, undefined)!;
  assert.equal(wants(prefs, e), true);
  assert.equal(wants({ ...prefs, events: [] }, e), false);
  const msgs = compose([e, { kind: "delivered", shipmentId: "a", title: "Skillet" }, { kind: "delivered", shipmentId: "b", title: "Shoes" }], prefs);
  assert.equal(msgs.length, 2);
  assert.equal(msgs[0]!.title, "17TRACK is out of free credits");
});

test("wake: only when something is due, nothing read lately, and not too often", () => {
  const base = { due: 2, devices: 1, lastWake: null, lastRead: null };
  assert.equal(shouldWake(base, NOW), true);
  assert.equal(shouldWake({ ...base, due: 0 }, NOW), false);
  assert.equal(shouldWake({ ...base, devices: 0 }, NOW), false);
  assert.equal(shouldWake({ ...base, lastWake: new Date(NOW - 10 * 60_000).toISOString() }, NOW), false);
  assert.equal(shouldWake({ ...base, lastRead: { value: "ok", updated_at: new Date(NOW - 10 * 60_000).toISOString() } }, NOW), false);
  assert.equal(shouldWake({ ...base, lastRead: { value: "ok", updated_at: hoursAgo(2) } }, NOW), true);
  assert.equal(shouldWake({ ...base, lastRead: { value: "challenge", updated_at: hoursAgo(2) } }, NOW), false);
});

test("Gmail script carries the address and key, and parses", () => {
  const s = gmailScript("https://inbound.example.com/api/gmail", "k3y");
  assert.match(s, /const INBOUND_URL = "https:\/\/inbound\.example\.com\/api\/gmail";/);
  assert.match(s, /const INBOUND_KEY = "k3y";/);
  new Function(s);
});
