// A package waiting at a pickup point: delivered or ready for pickup, never late.
import assert from "node:assert/strict";
import { test } from "node:test";
import { applyPickup, isCollected, isWaiting, pickupIsDelivered } from "../src/carriers/pickup.ts";
import { mapTrackInfo } from "../src/carriers/seventeentrack.ts";
import { compose, detect, parsePrefs, wants } from "../src/worker/notify-core.ts";
import type { TrackingEvent, TrackingResult } from "../src/carriers/types.ts";

const ev = (timestamp: string, description: string, status: TrackingEvent["status"] = "in_transit", location?: string): TrackingEvent => ({ timestamp, description, status, location });

// Newest first, as the adapters return them. Wording from a real UPS outbound label.
const accessPoint: TrackingResult = {
  carrier: "ups",
  trackingNumber: "1Z999AA10123456784",
  status: "in_transit",
  statusText: "UPS Access Point™ possession",
  etaDate: "2026-12-05",
  events: [
    ev("2026-12-05T09:45:00-05:00", "UPS Access Point™ possession", "in_transit", "Burlington, VT, US"),
    ev("2026-12-05T09:44:00-05:00", "UPS Access Point™ possession", "in_transit", "Burlington, VT, US"),
    ev("2026-12-05T09:20:00-05:00", "Delivered to UPS Access Point™", "delivered", "Burlington, VT, US"),
    ev("2026-12-04T22:00:00-05:00", "The package will be delivered to the recipient's preferred UPS Access Point™ location.", "in_transit"),
    ev("2026-12-04T08:00:00-05:00", "Arrived at Facility", "in_transit", "South Burlington, VT, US"),
  ],
  url: "",
  raw: null,
};

test("pickup wording: waiting, collected, and look-alikes", () => {
  for (const t of ["Available for Pickup", "Delivered to UPS Access Point™", "UPS Access Point™ possession", "Held for Customer Pickup",
    "Ready for pickup at FedEx OnSite", "Awaiting customer pickup", "Delivered to parcel locker"]) assert.ok(isWaiting(t), t);
  for (const t of ["Picked up", "Picked Up by UPS", "The package will be delivered to the recipient's preferred UPS Access Point™ location.",
    "Out for delivery", "Delivered", "Delivered, Front Door/Porch", "Arrived at FedEx location", "Departed FedEx location"]) assert.ok(!isWaiting(t), t);
  assert.ok(isWaiting("At FedEx location"));
  assert.ok(isCollected("Picked up by customer"));
  assert.ok(!isCollected("Picked up"));
});

test("setting on: at a pickup point is delivered, from when it got there", () => {
  const r = applyPickup(accessPoint, true);
  assert.equal(r.status, "delivered");
  assert.equal(r.statusText, "Ready for pickup");
  assert.equal(r.deliveredAt, "2026-12-05T09:20:00-05:00");
  assert.equal(r.etaDate, undefined);
});

test("setting off: ready for pickup, no date to be late against", () => {
  const r = applyPickup(accessPoint, false);
  assert.equal(r.status, "ready_for_pickup");
  assert.equal(r.etaDate, undefined);
  assert.equal(r.deliveredAt, undefined);
  assert.equal(r.lastLocation, "Burlington, VT, US");
});

test("collected afterwards is delivered either way; other results are untouched", () => {
  const picked = { ...accessPoint, events: [ev("2026-12-06T12:00:00-05:00", "Picked up by customer", "in_transit"), ...accessPoint.events] };
  assert.equal(applyPickup(picked, false).status, "delivered");
  const moving = { ...accessPoint, events: accessPoint.events.slice(3) };
  assert.equal(applyPickup(moving, false), moving);
  // Sent back after sitting there: no longer waiting.
  const back = { ...accessPoint, status: "exception" as const, events: [ev("2026-12-12T09:00:00-05:00", "Returning to sender", "exception"), ...accessPoint.events] };
  assert.equal(applyPickup(back, false).status, "exception");
});

test("the setting: unset or anything but no counts as delivered", () => {
  assert.ok(pickupIsDelivered(undefined));
  assert.ok(pickupIsDelivered("1"));
  assert.ok(!pickupIsDelivered("0"));
});

test("17TRACK: a heads-up about the Access Point isn't a delivery", () => {
  const r = mapTrackInfo("ups", "1Z999AA10123456784", {
    track_info: {
      latest_status: { status: "InTransit", sub_status: "InTransit_Other" },
      latest_event: null,
      tracking: { providers: [{ events: [
        { time_iso: "2026-12-04T22:00:00-05:00", description: "The package will be delivered to the recipient's preferred UPS Access Point™ location.", sub_status: "Delivered_Other" },
      ] }] },
    },
  });
  assert.equal(r?.events[0]?.status, "in_transit");
});

const ship = (status: string, status_text: string | null = null) => ({
  id: "p1", title: "Gift", status: status as never, eta_date: null, eta_window: null, status_text, direction: "inbound", merchant: null, created_via: "email", archived_at: null,
});

test("notifications: its own Ready for pickup choice, with Open instead of Archive", () => {
  const was = { status: "in_transit", eta_date: null };
  const off = detect(ship("ready_for_pickup", "Ready for pickup"), was);
  const on = detect(ship("delivered", "Ready for pickup"), was);
  assert.equal(off?.kind, "pickup");
  assert.equal(on?.kind, "pickup");
  // Picked up later: no second notification under the setting that already called it delivered.
  assert.equal(detect(ship("delivered", "Picked up"), { status: "delivered", eta_date: null }), null);
  const base = { outgoing: true, combine: false, quiet: null, timeZone: "America/New_York" };
  const [m] = compose([on!], { ...base, events: ["pickup"], known: ["pickup", "delivered"] }, new Date("2026-12-05T15:00:00Z"));
  assert.equal(m?.body, "Ready for pickup");
  assert.equal(m?.category, "package");
  // Turned off in a build that offers it; an older build follows Delivered.
  assert.equal(wants({ ...base, events: ["delivered"], known: ["pickup", "delivered"] }, on!), false);
  assert.equal(wants({ ...base, events: ["delivered"], known: null }, on!), true);
  assert.deepEqual(parsePrefs({ events: ["pickup"], known: ["pickup", "bogus"] })?.known, ["pickup"]);
});
