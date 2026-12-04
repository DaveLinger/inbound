// How Claude's extraction is merged with the rules, for carriers Inbound can't track.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeExtraction, type ClaudeExtraction } from "../src/ingest/llm.ts";
import { parseEmail, type InboundEmail } from "../src/ingest/parse.ts";

const mail = (text: string): InboundEmail => ({
  envelopeFrom: "someone+caf_=pkg@gmail.com",
  to: "pkg@track.example.com",
  fromAddress: "orders@example-shop.com",
  fromName: "Example Shop",
  subject: "Your order has shipped",
  text,
  html: "",
  receivedAt: new Date("2026-12-02T15:00:00Z"),
});

const ai = (s: Partial<ClaudeExtraction["shipments"][number]>): ClaudeExtraction =>
  ({
    is_shipping_email: true,
    shipments: [
      {
        tracking_number: null,
        carrier: null,
        item_name: "Wool socks",
        merchant: "Example Shop",
        order_number: null,
        direction: "inbound",
        category: null,
        eta_date: null,
        status: "in_transit",
        ...s,
      },
    ],
  }) as ClaudeExtraction;

test("a DHL number in the email is kept as an other-carrier package", () => {
  const e = mail("Your order shipped with DHL Express. Tracking number: 4580194702");
  const r = mergeExtraction(e, parseEmail(e), ai({ tracking_number: "4580194702", carrier: "dhl" }));
  assert.equal(r.shipments.length, 1);
  assert.equal(r.shipments[0]!.trackingNumber, "4580194702");
  assert.equal(r.shipments[0]!.carrier, undefined);
  assert.equal(r.shipments[0]!.carrierName, "DHL");
});

test("an unnamed carrier keeps the number with no name", () => {
  const e = mail("Shipped via a regional courier. Tracking: RC88231907US-A");
  const r = mergeExtraction(e, parseEmail(e), ai({ tracking_number: "RC88231907US-A", carrier: "other" }));
  assert.equal(r.shipments[0]!.trackingNumber, "RC88231907USA");
  assert.equal(r.shipments[0]!.carrierName, undefined);
});

test("numbers claimed for UPS/FedEx/USPS still need their check digit", () => {
  const e = mail("Shipped via UPS. Tracking number: 1Z999AA10123456785");
  const r = mergeExtraction(e, parseEmail(e), ai({ tracking_number: "1Z999AA10123456785", carrier: "ups" }));
  assert.equal(r.shipments[0]!.trackingNumber, undefined);
});

test("a number Claude made up (not in the email) is dropped", () => {
  const e = mail("Your DHL package is on its way.");
  const r = mergeExtraction(e, parseEmail(e), ai({ tracking_number: "4580194702", carrier: "dhl" }));
  assert.equal(r.shipments[0]!.trackingNumber, undefined);
});

test("a gift keeps its recipient when Claude names the store", () => {
  const e = { ...mail("Thanks for your order! Ordered Shipped Out for delivery Delivered Arriving tomorrow Benn - CEDAR PARK, TX Order # 114-0000000-0000000"), fromAddress: "auto-confirm@amazon.com", fromName: "Amazon.com", subject: "Ordered 1 item: Packaging Supplies" };
  const r = mergeExtraction(e, parseEmail(e, { ownerName: "Dave Linger" }), ai({ merchant: "Amazon.com", direction: "outbound", category: "gift" }));
  assert.equal(r.shipments[0]!.direction, "outbound");
  assert.equal(r.shipments[0]!.merchant, "Benn");
});
