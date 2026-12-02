// USPS tracking pages as the apps' page script sends them (rows copied from real pages).
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseUspsDate, parseUspsEta, readUspsPage } from "../src/carriers/web-read.ts";
import { webCheckDue } from "../src/worker/cadence.ts";

const N = "9235322791205295525152";

test("dates and expected delivery", () => {
  assert.equal(parseUspsDate("November 24, 2026 2:32 PM"), "2026-11-24T14:32:00");
  assert.equal(parseUspsDate("  December 2, 2026 12:40 AM \n"), "2026-12-02T00:40:00");
  assert.equal(parseUspsDate("November 21, 2026"), "2026-11-21T00:00:00");
  assert.equal(parseUspsDate(""), null);
  assert.equal(parseUspsEta("THURSDAY 3 December 2026 by 9:00pm"), "2026-12-03");
  assert.equal(parseUspsEta("December 3, 2026"), "2026-12-03");
  assert.equal(parseUspsEta(null), null);
});

test("in transit with an expected date", () => {
  const r = readUspsPage(N, {
    eta: "THURSDAY 3 December 2026 by 9:00pm",
    steps: [
      { status: "On the Way", detail: "Arrived at USPS Facility", location: "PITTSBURGH PA DISTRIBUTION CENTER", date: "December 2, 2026 2:34 AM" },
      { detail: "In Transit to Next Facility", location: "", date: "December 2, 2026 12:40 AM" },
      { detail: "Accepted at USPS Facility", location: "EDISON, NJ 08817", date: "December 1, 2026 4:25 PM" },
      { detail: "Shipping Label Created", location: "PERTH AMBOY, NJ 08861", date: "November 29, 2026 10:19 PM" },
      { detail: "Pre-Shipment Info Sent to USPS", location: "", date: "November 29, 2026" },
    ],
  });
  assert.ok("result" in r);
  assert.equal(r.result.status, "in_transit");
  assert.equal(r.result.statusText, "Arrived at USPS Facility");
  assert.equal(r.result.etaDate, "2026-12-03");
  assert.equal(r.result.lastLocation, "PITTSBURGH PA DISTRIBUTION CENTER");
  assert.equal(r.result.events.length, 5);
  assert.equal(r.result.events.at(-1)!.status, "label_created");
  assert.equal(r.result.url, `https://tools.usps.com/tracking/${N}`);
});

test("delivered", () => {
  const r = readUspsPage(N, {
    eta: null,
    steps: [
      { status: "Delivered", detail: "Delivered, Front Door/Porch", location: "FAIRMONT, WV 26554", date: "November 24, 2026 2:32 PM" },
      { detail: "Out for Delivery", location: "FAIRMONT, WV 26554 ", date: "November 24, 2026 7:07 AM" },
    ],
  });
  assert.ok("result" in r);
  assert.equal(r.result.status, "delivered");
  assert.equal(r.result.deliveredAt, "2026-11-24T14:32:00");
  assert.equal(r.result.events[1]!.status, "out_for_delivery");
  assert.equal(r.result.etaDate, undefined);
});

test("label only", () => {
  const r = readUspsPage(N, { steps: [{ status: "USPS Awaiting Item", detail: "Shipping Label Created", location: "RANCHO CUCAMONGA, CA 91739 ", date: "November 30, 2026 8:49 PM" }] });
  assert.ok("result" in r);
  assert.equal(r.result.status, "label_created");
});

test("problems", () => {
  const attempted = readUspsPage(N, { steps: [{ status: "Alert", detail: "Delivery Attempted - No Access to Delivery Location", date: "December 1, 2026 1:00 PM" }] });
  assert.ok("result" in attempted && attempted.result.status === "exception");
  assert.deepEqual(readUspsPage(N, { steps: [], text: "Access Denied. Reference #18.2f3c" }), { error: "challenge" });
  assert.deepEqual(readUspsPage(N, { steps: [], text: "Status Not Available. The tracking number may be incorrect" }), { error: "not_found" });
  assert.deepEqual(readUspsPage(N, { steps: [], text: "USPS Tracking" }), { error: "unreadable" });
});

test("web checks: no more than every 45 minutes, none once delivered", () => {
  const now = Date.parse("2026-12-02T12:00:00Z");
  const base = { status: "out_for_delivery" as const, eta_date: null, created_at: "2026-12-01T00:00:00Z" };
  assert.equal(webCheckDue({ ...base, client_checked_at: null }, now), true);
  assert.equal(webCheckDue({ ...base, client_checked_at: "2026-12-02T11:30:00Z" }, now), false);
  assert.equal(webCheckDue({ ...base, client_checked_at: "2026-12-02T11:10:00Z" }, now), true);
  assert.equal(webCheckDue({ ...base, status: "delivered", client_checked_at: null }, now), false);
});
