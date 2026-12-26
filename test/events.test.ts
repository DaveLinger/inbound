import assert from "node:assert/strict";
import { test } from "node:test";
import { canMerge, eventMs, tidyHistory } from "../src/worker/db.ts";
import { tidyScan } from "../src/carriers/web-read.ts";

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
  const fresh = { direction: "inbound" as const, archived_at: null, created_at: new Date().toISOString() };
  assert.equal(canMerge({ carrier_url: box, tracking_number: null }, fresh), true);
  // An order page can list several boxes.
  assert.equal(canMerge({ carrier_url: order, tracking_number: null }, fresh), false);
  assert.equal(canMerge({ carrier_url: null, tracking_number: null }, fresh), false);
  // Not into something finished or old (USPS reuses numbers), or outgoing.
  assert.equal(canMerge({ carrier_url: box, tracking_number: null }, { ...fresh, archived_at: "2026-01-01T00:00:00Z" }), false);
  assert.equal(canMerge({ carrier_url: box, tracking_number: null }, { ...fresh, created_at: "2025-01-01T00:00:00Z" }), false);
  assert.equal(canMerge({ carrier_url: box, tracking_number: null }, { ...fresh, direction: "outbound" }), false);
});

test("ups.com's milestone prefix comes off the scan text", () => {
  assert.equal(tidyScan("Out for Delivery, Out For Delivery Today"), "Out For Delivery Today");
  assert.equal(tidyScan("On the Way, Loaded on Delivery Vehicle"), "Loaded on Delivery Vehicle");
  assert.equal(tidyScan("Processing at UPS Facility"), "Processing at UPS Facility");
  // A comma that isn't a milestone stays.
  assert.equal(tidyScan("Delivered, DELIVERED"), "DELIVERED");
  // The milestone is the news there: kept.
  assert.equal(tidyScan("Delivered, Front Door"), "Delivered, Front Door");
  assert.equal(tidyScan("Arrived at Facility, Hodgkins"), "Arrived at Facility, Hodgkins");
});

test("history: an email repeating a scan is left out, a scan read twice shows once", () => {
  const tz = "America/New_York";
  const row = (timestamp: string, status: string, description: string, source = "carrier") => ({ timestamp, status, description, source });
  const shown = tidyHistory([
    row("2026-12-03T07:03:29-05:00", "out_for_delivery", "On the Way, Loaded on Delivery Vehicle"),
    row("2026-12-03T09:21:58-05:00", "out_for_delivery", "Out for Delivery, Out For Delivery Today"),
    row("2026-12-03T09:21:58-05:00", "out_for_delivery", "Out For Delivery Today"),
    row("2026-12-03T14:27:18.005Z", "out_for_delivery", "Out for delivery", "email"),
    row("2026-12-03T06:57:35-05:00", "in_transit", "Processing at UPS Facility"),
  ], tz).map((e) => e.description);
  assert.deepEqual(shown, ["Out For Delivery Today", "Loaded on Delivery Vehicle", "Processing at UPS Facility"]);
  // An email with no scan to match stays.
  const alone = tidyHistory([row("2026-12-03T00:17:11Z", "delivered", "Delivered", "email"), row("2026-12-02T10:00:00-05:00", "in_transit", "Departed")], tz);
  assert.equal(alone.length, 2);
});
