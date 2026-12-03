import assert from "node:assert/strict";
import { test } from "node:test";
import { canMerge, eventMs } from "../src/worker/db.ts";

test("zoneless carrier times sort against UTC ones", () => {
  const tz = "America/New_York";
  // 7:45 local in December is 12:45 UTC.
  assert.equal(eventMs("2026-12-03T07:45:00", tz), Date.parse("2026-12-03T12:45:00Z"));
  assert.equal(eventMs("2026-07-03T07:45:00", tz), Date.parse("2026-07-03T11:45:00Z"));
  assert.equal(eventMs("2026-12-03T12:49:48.206Z", tz), Date.parse("2026-12-03T12:49:48.206Z"));
  assert.equal(eventMs("2026-12-03T07:45:00-06:00", tz), Date.parse("2026-12-03T13:45:00Z"));
  const ofd = eventMs("2026-12-03T08:10:00", tz), digest = eventMs("2026-12-03T12:49:48.206Z", tz);
  assert.ok(ofd > digest);
});

test("a 17TRACK package gets a page read when it has no date or no recent scan", async () => {
  const { needsPageRead } = await import("../src/worker/cadence.ts");
  const now = Date.parse("2026-12-03T17:00:00Z");
  const hours = (h: number) => now - h * 3600_000;
  assert.equal(needsPageRead({ status: "in_transit", eta_date: null, last_event_ms: hours(1) }, now), true);
  assert.equal(needsPageRead({ status: "in_transit", eta_date: "2026-12-04", last_event_ms: hours(16) }, now), true);
  assert.equal(needsPageRead({ status: "in_transit", eta_date: "2026-12-04", last_event_ms: hours(2) }, now), false);
  assert.equal(needsPageRead({ status: "delivered", eta_date: null, last_event_ms: null }, now), false);
});

test("an Amazon box merges into the carrier's package only from a one-box page", () => {
  const box = "https://www.amazon.com/progress-tracker/package?orderId=111-1111111-1111111&shipmentId=Abc&packageIndex=0";
  const order = "https://www.amazon.com/your-orders/order-details?orderID=111-1111111-1111111";
  const fresh = { direction: "inbound", archived_at: null, created_at: new Date().toISOString() };
  assert.equal(canMerge({ carrier_url: box, tracking_number: null }, fresh), true);
  // An order page can list several boxes.
  assert.equal(canMerge({ carrier_url: order, tracking_number: null }, fresh), false);
  assert.equal(canMerge({ carrier_url: null, tracking_number: null }, fresh), false);
  // Not into something finished or old (USPS reuses numbers), or outgoing.
  assert.equal(canMerge({ carrier_url: box, tracking_number: null }, { ...fresh, archived_at: "2026-01-01T00:00:00Z" }), false);
  assert.equal(canMerge({ carrier_url: box, tracking_number: null }, { ...fresh, created_at: "2025-01-01T00:00:00Z" }), false);
  assert.equal(canMerge({ carrier_url: box, tracking_number: null }, { ...fresh, direction: "outbound" }), false);
});
