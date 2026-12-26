// "Delivered" that isn't yet, and which day "tomorrow" is. A wrong "delivered" files the package
// away and stops its tracking, so every phrase here came out as delivered before.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mapText } from "../src/carriers/usps.ts";
import { readFedexPage, readUpsPage } from "../src/carriers/web-read.ts";
import { mergeExtraction, type ClaudeExtraction } from "../src/ingest/llm.ts";
import { parseEmail, referenceDay, statusFromText, type InboundEmail } from "../src/ingest/parse.ts";

const mail = (p: Partial<InboundEmail>): InboundEmail => ({
  envelopeFrom: "x@example.com", to: "pkg@example.com", fromAddress: "store@example.com", fromName: "Example Store",
  subject: "", text: "", html: "", receivedAt: new Date("2026-12-01T15:00:00Z"), ...p,
});

test("deliveries still to come aren't delivered", () => {
  for (const s of [
    "Your package will be delivered tomorrow",
    "Your package will be\ndelivered tomorrow",
    "Your package is scheduled to be delivered on Friday",
    "Your order should be safely delivered this week",
    "Your package has not been delivered yet",
    "Your package has not yet been delivered",
    "Your package hasn't been delivered",
    "Your package hasn’t been delivered",
    "If your package was delivered to the wrong address, tell us",
    "Get it delivered tomorrow",
  ]) assert.notEqual(statusFromText(s).status, "delivered", s);
});

test("a failed delivery is a problem", () => {
  for (const s of ["Your package could not be delivered", "We're sorry, your package couldn't be delivered today", "Your package was unable to be delivered"])
    assert.equal(statusFromText(s).status, "exception", s);
  // Boilerplate about what happens if it fails isn't a failure.
  assert.equal(statusFromText("Your order has shipped. If it could not be delivered, the carrier will try again.").status, "in_transit");
});

test("real deliveries still read as delivered", () => {
  for (const s of [
    "Your package was delivered",
    "Delivered: your Anker charger",
    "Your package has been delivered",
    "Your packages were delivered to the front door",
    "Your package could not be delivered yesterday. It was delivered today at 2:14 PM.",
    "Your package did not need a signature. Delivered at the front door.",
  ]) assert.equal(statusFromText(s).status, "delivered", s);
});

test("carrier pages: a failed or future delivery isn't delivered", () => {
  assert.equal(mapText("Your item could not be delivered on December 1"), "exception");
  assert.equal(mapText("Your item will be delivered on December 2"), "in_transit");
  assert.equal(mapText("Your item was delivered in or at the mailbox"), "delivered");
  assert.equal(mapText("Delivered, Front Door/Porch"), "delivered");
  const step = (detail: string) => ({ steps: [{ detail, date: "12/01/2026, 6:29 P.M.", location: "FAIRMONT, WV" }] });
  for (const read of [readUpsPage, readFedexPage]) {
    const status = (detail: string) => { const r = read("1", step(detail)); return "result" in r ? r.result.status : r.error; };
    assert.equal(status("The package could not be delivered"), "exception");
    assert.equal(status("Your package will be delivered by end of day"), "in_transit");
    assert.equal(status("Delivered"), "delivered");
  }
});

test("Claude can overrule a delivered reading, and nothing else", () => {
  const ai = (status: ClaudeExtraction["shipments"][number]["status"]): ClaudeExtraction => ({
    is_shipping_email: true,
    shipments: [{ tracking_number: "327439719584", carrier: "fedex", item_name: "Lamp", merchant: null, order_number: null, direction: "inbound", category: null, eta_date: "2026-12-02", status }],
  });
  const wrong = mail({ subject: "Delivered soon", text: "FedEx tracking number 327439719584" });
  const base = parseEmail(wrong);
  assert.equal(base.shipments[0]?.status, "delivered");
  const fixed = mergeExtraction(wrong, base, ai("in_transit")).shipments[0]!;
  assert.equal(fixed.status, "in_transit");
  assert.equal(fixed.statusText, undefined);
  assert.equal(fixed.etaDate, "2026-12-02");
  assert.equal(mergeExtraction(wrong, base, ai(null)).shipments[0]?.status, "delivered");
  const moving = mail({ subject: "Out for delivery", text: "FedEx tracking number 327439719584" });
  assert.equal(mergeExtraction(moving, parseEmail(moving), ai("in_transit")).shipments[0]?.status, "out_for_delivery");
});

test("an evening email's tomorrow is counted from the day it is where you are", () => {
  // Thursday 10 December, 9pm in New York; already Friday in UTC.
  const at = { subject: "Your order has shipped", receivedAt: new Date("2026-12-11T02:00:00Z") };
  const eta = (text: string, timeZone?: string) => parseEmail(mail({ ...at, text: `${text}. FedEx tracking number 327439719584` }), { timeZone }).shipments[0]?.etaDate;
  assert.equal(eta("Arriving tomorrow"), "2026-12-11");
  assert.equal(eta("Arriving tomorrow", "America/New_York"), "2026-12-11");
  assert.equal(eta("Arriving today"), "2026-12-10");
  assert.equal(eta("Arriving Thursday"), "2026-12-10");
  assert.equal(eta("Arriving tomorrow", "Europe/London"), "2026-12-12");
  assert.equal(eta("Arriving tomorrow", "Not/AZone"), "2026-12-12");
});

test("a forwarded email's day comes from its own header", () => {
  const fwd = (date: string) => referenceDay(mail({
    receivedAt: new Date("2026-12-11T15:00:00Z"),
    text: `---------- Forwarded message ---------\nFrom: Store <store@example.com>\nDate: ${date}\nSubject: Shipped\n\nArriving tomorrow`,
  }), "America/New_York");
  // No zone: the day as written, late or early.
  assert.equal(fwd("Tue, Nov 24, 2026 at 9:05 PM"), "2026-11-24");
  assert.equal(fwd("Tue, Nov 24, 2026 at 12:40 AM"), "2026-11-24");
  // With one, it's converted.
  assert.equal(fwd("Wed, 25 Nov 2026 02:05:00 +0000"), "2026-11-24");
});
