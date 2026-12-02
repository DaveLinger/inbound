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

// UPS and FedEx rows as the page script collects them (copied from real pages).
import { parseSlashDate, parseWindow, readFedexPage, readUpsPage, readWebPage, webTrackUrl } from "../src/carriers/web-read.ts";

test("slash dates and windows", () => {
  assert.equal(parseSlashDate("12/01/2026 6:29 P.M."), "2026-12-01T18:29:00");
  assert.equal(parseSlashDate("Monday, 11/30/26 1:36 PM"), "2026-11-30T13:36:00");
  assert.equal(parseSlashDate("Tuesday, 12/1/26 12:09 AM"), "2026-12-01T00:09:00");
  assert.equal(parseWindow("Tomorrow, December 03 , 2:15 P.M. - 5:15 P.M."), "14:15–17:15");
  assert.equal(parseWindow("11:20am-3:20pm"), "11:20–15:20");
});

test("UPS on the way, with a window", () => {
  const r = readUpsPage("1ZG2X7R5P260005900", {
    headline: "On the Way",
    eta: "Estimated delivery help Tomorrow, December 03 , 2:15 P.M. - 5:15 P.M.",
    steps: [
      { date: "12/02/2026 6:47 A.M.", status: "On the Way", detail: "Arrived at Facility", location: "New Stanton, PA, United States" },
      { date: "12/02/2026 2:24 A.M.", status: "", detail: "Departed from Facility", location: "Sharonville, OH, United States" },
      { date: "12/01/2026 8:51 A.M.", status: "Label Created", detail: "Shipper created a label, UPS has not received the package yet.", location: "United States" },
    ],
  }, new Date("2026-12-02T18:00:00Z"));
  assert.ok("result" in r);
  assert.equal(r.result.status, "in_transit");
  assert.equal(r.result.etaDate, "2026-12-03");
  assert.equal(r.result.etaWindow, "14:15–17:15");
  assert.equal(r.result.statusText, "Arrived at Facility");
  assert.equal(r.result.events.at(-1)!.status, "label_created");
});

test("UPS delivered", () => {
  const r = readUpsPage("1ZXCX3FS0312377433", {
    headline: "Delivered check_circle",
    eta: "Tuesday, December 01 Left at the Front Door at 6:29 P.M.",
    steps: [
      { date: "12/01/2026 6:29 P.M.", status: "Delivered", detail: "DELIVERED", location: "FAIRMONT, WV, US" },
      { date: "12/01/2026 9:26 A.M.", status: "Out for Delivery", detail: "Out For Delivery Today", location: "Pleasant Valley, WV, United States" },
      { date: "12/01/2026 2:28 A.M.", status: "On the Way", detail: "Loaded on Delivery Vehicle", location: "Pleasant Valley, WV, United States" },
    ],
  });
  assert.ok("result" in r);
  assert.equal(r.result.status, "delivered");
  assert.equal(r.result.deliveredAt, "2026-12-01T18:29:00");
  assert.equal(r.result.etaDate, undefined);
  assert.equal(r.result.events[1]!.status, "out_for_delivery");
});

test("FedEx on the way, oldest scan first on the page", () => {
  const r = readFedexPage("327439719584", {
    eta: "Shipment overview TRACKING NUMBER 327439719584 SHIP DATE 11/30/2026 ESTIMATED DELIVERY DATE 12/07/2026 ESTIMATED BETWEEN 11:20am-3:20pm Services SERVICE FedEx Home Delivery",
    steps: [
      { date: "Friday, 11/27/26 7:06 PM", detail: "Shipment information sent to FedEx", location: null },
      { date: "Monday, 11/30/26 4:08 PM", detail: "Picked up", location: "CITY OF INDUSTRY, CA" },
      { date: "Wednesday, 12/2/26 2:04 AM", detail: "On the way", location: "BLUEWATER, NM" },
    ],
  });
  assert.ok("result" in r);
  assert.equal(r.result.status, "in_transit");
  assert.equal(r.result.statusText, "On the way");
  assert.equal(r.result.etaDate, "2026-12-07");
  assert.equal(r.result.etaWindow, "11:20–15:20");
  assert.equal(r.result.lastLocation, "BLUEWATER, NM");
  assert.equal(r.result.events.at(-1)!.status, "label_created");
});

test("FedEx delivered", () => {
  const r = readFedexPage("309399178308", {
    eta: "Shipment overview TRACKING NUMBER 309399178308 SHIP DATE 11/30/2026 STANDARD TRANSIT 12/01/2026 DELIVERED 12/01/2026 at 3:34 pm Services",
    steps: [
      { date: "Monday, 11/30/26 1:36 PM", detail: "Shipment information sent to FedEx" },
      { date: "Tuesday, 12/1/26 3:34 PM", detail: "Delivered", location: "FAIRMONT, WV" },
    ],
  });
  assert.ok("result" in r);
  assert.equal(r.result.status, "delivered");
  assert.equal(r.result.deliveredAt, "2026-12-01T15:34:00");
});

test("routing by carrier", () => {
  assert.match(webTrackUrl("ups", "1Z1"), /^https:\/\/www\.ups\.com\/track\?tracknum=1Z1/);
  assert.match(webTrackUrl("fedex", "123"), /^https:\/\/www\.fedex\.com\/fedextrack\/\?trknbr=123$/);
  assert.deepEqual(readWebPage("fedex", "1", { steps: [], text: "Access Denied" }), { error: "challenge" });
  assert.deepEqual(readWebPage("ups", "1", { steps: [], text: "We could not locate the shipment details for this tracking number." }), { error: "not_found" });
});
