// Parser tests on synthetic emails modeled on real carrier and merchant
// formats. Replace or extend with scrubbed real emails as they arrive.
import assert from "node:assert/strict";
import { test } from "node:test";
import { passesChecksum, trackingNumberFor } from "../src/carriers/checksum.ts";
import { detectCarriers } from "../src/carriers/detect.ts";
import { etaFromText, findTrackingNumbers, parseEmail, parseLooseDate, type InboundEmail } from "../src/ingest/parse.ts";
import { nextPollDelay } from "../src/worker/cadence.ts";

const REF = new Date("2026-12-01T15:00:00Z"); // a Tuesday

function email(p: Partial<InboundEmail>): InboundEmail {
  return {
    envelopeFrom: "someone+caf_=pkg@gmail.com",
    to: "pkg@track.linger.dev",
    fromAddress: "store@example.com",
    fromName: "Example Store",
    subject: "",
    text: "",
    html: "",
    receivedAt: REF,
    ...p,
  };
}

test("check digits accept Dave's real numbers", () => {
  assert.ok(passesChecksum("ups", "1ZCF88J90351794276"));
  assert.ok(passesChecksum("fedex", "327439719584"));
  assert.ok(passesChecksum("usps", "9200969970001793158719"));
  assert.ok(!passesChecksum("usps", "9200969970001793158710"));
  assert.ok(!passesChecksum("fedex", "327439719585"));
});

test("detection prefers USPS for 92… numbers", () => {
  assert.deepEqual(detectCarriers("9200969970001793158719"), ["usps", "fedex"]);
});

test("ignores phone and order numbers in body text", () => {
  const found = findTrackingNumbers("Call 18005551234 or see order 112-3456789-1234567. Ref 123456789013.", "");
  assert.deepEqual(found, []);
});

test("finds numbers in grouped digits and tracking links", () => {
  const found = findTrackingNumbers(
    "Your tracking number is 9200 9699 7000 1793 1587 19.",
    '<a href="https://click.example.com/?u=https%3A%2F%2Fwww.fedex.com%2Ffedextrack%2F%3Ftrknbr%3D327439719584">Track</a>',
  );
  const byNum = Object.fromEntries(found.map((f) => [f.number, f]));
  assert.equal(byNum["9200969970001793158719"]?.carrier, "usps");
  assert.equal(byNum["327439719584"]?.carrier, "fedex");
  assert.equal(byNum["327439719584"]?.strong, true);
});

test("dates resolve against the received date", () => {
  assert.equal(parseLooseDate("Thursday", REF), "2026-12-03");
  assert.equal(parseLooseDate("tomorrow", REF), "2026-12-02");
  assert.equal(parseLooseDate("Dec 7", REF), "2026-12-07");
  assert.equal(parseLooseDate("Jan 3", REF), "2027-01-03");
  assert.equal(parseLooseDate("12/04/2026", REF), "2026-12-04");
  assert.equal(etaFromText("Estimated delivery: Friday, December 5", REF), "2026-12-05");
  assert.equal(etaFromText("Scheduled Delivery: Thursday, 12/03/2026", REF), "2026-12-03");
});

test("Gmail forwarding confirmation", () => {
  const r = parseEmail(
    email({
      fromAddress: "forwarding-noreply@google.com",
      subject: "(#123456789) Gmail Forwarding Confirmation - Receive Mail from someone@gmail.com",
      text:
        "someone@gmail.com has requested to automatically forward mail to your email address pkg@track.linger.dev.\n" +
        "Confirmation code: 123456789\n\nTo allow someone@gmail.com to automatically forward mail to your address, please click the link below to confirm the request:\n\n" +
        "https://mail-settings.google.com/mail/vf-%5BABC%5D-xyz\n",
    }),
  );
  assert.equal(r.kind, "gmail_verification");
  assert.equal(r.verification?.code, "123456789");
  assert.match(r.verification?.link ?? "", /^https:\/\/mail-settings\.google\.com/);
});

test("UPS My Choice style notice", () => {
  const r = parseEmail(
    email({
      fromAddress: "mcinfo@ups.com",
      fromName: "UPS",
      subject: "UPS Update: Package Scheduled for Delivery Thursday, 12/03/2026",
      text:
        "Your package is on its way.\nScheduled Delivery Date: Thursday, 12/03/2026\nShipped From:\nLiquid Ministry\n" +
        "Tracking Number: 1ZCF88J90351794276\nNumber of Packages: 1\n",
    }),
  );
  assert.equal(r.kind, "carrier_notice");
  assert.equal(r.shipments.length, 1);
  const s = r.shipments[0]!;
  assert.equal(s.trackingNumber, "1ZCF88J90351794276");
  assert.equal(s.carrier, "ups");
  assert.equal(s.status, "in_transit");
  assert.equal(s.etaDate, "2026-12-03");
  assert.equal(s.merchant, "Liquid Ministry");
  assert.equal(s.direction, "inbound");
});

test("USPS delivered notice", () => {
  const r = parseEmail(
    email({
      fromAddress: "auto-reply@usps.com",
      subject: "USPS® Item Delivered, In/At Mailbox 9200969970001793158719",
      text: "Your item was delivered in or at the mailbox at 1:12 pm on December 1, 2026.\nTracking Number: 9200969970001793158719",
    }),
  );
  assert.equal(r.kind, "carrier_notice");
  assert.equal(r.shipments[0]?.status, "delivered");
  assert.equal(r.shipments[0]?.etaDate, undefined);
});

test("merchant shipping confirmation", () => {
  const r = parseEmail(
    email({
      fromAddress: "orders@openbottles.example",
      fromName: "Open Bottles",
      subject: 'Your order of "Hario V60 Kettle" has shipped',
      text: "Good news! Order #OB-20481 is on its way.\nArriving Friday.\nFedEx tracking number: 327439719584",
    }),
  );
  assert.equal(r.kind, "merchant");
  const s = r.shipments[0]!;
  assert.equal(s.title, "Hario V60 Kettle");
  assert.equal(s.merchant, "Open Bottles");
  assert.equal(s.carrier, "fedex");
  assert.equal(s.orderNumber, "OB-20481");
  assert.equal(s.etaDate, "2026-12-04");
  assert.equal(s.confidence, "medium");
});

test("return label is outbound / return", () => {
  const r = parseEmail(
    email({
      fromAddress: "returns@shop.example",
      fromName: "Shop Returns",
      subject: "Your return label is ready",
      text: "Print your label and drop off at any UPS location. Tracking: 1ZCF88J90351794276. Refund issued once received.",
    }),
  );
  const s = r.shipments[0]!;
  assert.equal(s.direction, "outbound");
  assert.equal(s.category, "return");
});

test("marketing email is unrelated", () => {
  const r = parseEmail(email({ subject: "Black Friday: 40% off everything", text: "Huge savings this week only." }));
  assert.equal(r.kind, "unrelated");
});

test("poll cadence", () => {
  const now = Date.parse("2026-12-01T12:00:00Z");
  const created = "2026-11-28T00:00:00Z";
  assert.equal(nextPollDelay("delivered", null, created, now), null);
  assert.equal(nextPollDelay("out_for_delivery", null, created, now), 20 * 60_000);
  assert.equal(nextPollDelay("in_transit", "2026-12-01", created, now), 60 * 60_000);
  assert.equal(nextPollDelay("in_transit", "2026-12-07", created, now), 3 * 60 * 60_000);
  assert.equal(nextPollDelay("in_transit", null, "2026-10-01T00:00:00Z", now), null);
});

// Regressions from the first pass over real forwarded mail (2026-12-01).

test("prices with long decimals are not tracking numbers", () => {
  assert.deepEqual(findTrackingNumbers("Total 27.549999999999997 USD", ""), []);
});

test("progress bars and future tense don't mean delivered", () => {
  const amazon = parseEmail(
    email({
      fromAddress: "shipment-tracking@amazon.com",
      fromName: "Amazon.com",
      subject: "Shipped 1 item: Power Strips",
      text: "Your package was shipped! Ordered Shipped Out for delivery Delivered Arriving Saturday Dave - FAIRMONT, WV Order # 113-3208274-7516238",
    }),
    { ownerName: "Dave Linger" },
  );
  const s = amazon.shipments[0]!;
  assert.equal(s.status, "in_transit");
  assert.equal(s.title, "Power Strips");
  assert.equal(s.direction, "inbound");
  const later = parseEmail(
    email({ subject: "🚚 Your order has shipped!", text: "Your order is on the way. You'll receive another update when it's been delivered. FedEx 327439719584" }),
  );
  assert.equal(later.shipments[0]?.status, "in_transit");
  assert.equal(later.shipments[0]?.title, "Example Store");
});

test("an order shipping to someone else is an outbound gift", () => {
  const r = parseEmail(
    email({
      fromAddress: "shipment-tracking@amazon.com",
      subject: "Shipped 1 item: Electronics",
      text: "Your package was shipped! Arriving Saturday Dan - RICHMOND, KY Order # 113-8079510-5593046",
    }),
    { ownerName: "Dave Linger" },
  );
  assert.equal(r.shipments[0]?.direction, "outbound");
  assert.equal(r.shipments[0]?.category, "gift");
  assert.equal(r.shipments[0]?.merchant, "Dan");
});

test("tracking numbers that only appear in the HTML part", () => {
  const r = parseEmail(
    email({
      fromAddress: "USPSInformeddelivery@email.informeddelivery.usps.com",
      subject: "Your Daily Digest for Tue, 12/1 is ready to view",
      text: "You have 1 inbound package(s) arriving soon. View images at the link below.",
      html: "<table><tr><td>Package</td><td>9200969970001793158719</td></tr></table>",
    }),
  );
  assert.deepEqual(r.shipments.map((s) => s.trackingNumber), ["9200969970001793158719"]);
});

test("Pirate Ship: receipts are outbound labels, seller notices are inbound", () => {
  const receipt = parseEmail(
    email({
      fromAddress: "support@pirateship.com",
      fromName: "Pirate Ship",
      subject: "Receipt for $8.82 payment to Pirate Ship",
      text: "Date Type Description Total Balance Monday, 11/30/26 3:33 PM EST Label Pat Example: 1 Label Batch -$8.82 -$8.82",
    }),
  );
  assert.equal(receipt.final, true);
  assert.deepEqual(
    receipt.shipments.map((s) => [s.title, s.merchant, s.direction, s.status]),
    [["Label to Pat Example", "Pat Example", "outbound", "label_created"]],
  );
  const notice = parseEmail(
    email({
      fromAddress: "ship@pirateship.com",
      fromName: "Some Seller",
      subject: "Your shipment is on its way!",
      text: "Dear Dave, your package will ship on 11/09/26 via UPS Ground. Track: 1ZCF88J90351794276",
    }),
  );
  assert.equal(notice.shipments[0]?.direction, "inbound");
  assert.equal(notice.shipments[0]?.merchant, "Some Seller");
});

test("Pirate Ship: a BCC copy of my own tracking email is outbound to the recipient", () => {
  const r = parseEmail(
    email({
      fromAddress: "ship@pirateship.com",
      fromName: "Dave Linger",
      subject: "Your shipment is on its way!",
      text: "Dear Pat, We wanted to let you know that your package will ship on 12/02/26 via USPS Ground Advantage. Track: 9200969970001793158719",
    }),
    { ownerName: "Dave Linger" },
  );
  assert.equal(r.final, true);
  const s = r.shipments[0]!;
  assert.deepEqual([s.direction, s.merchant, s.title, s.trackingNumber], ["outbound", "Pat", "Package to Pat", "9200969970001793158719"]);
});

test("Pirate Ship: a label from me to me is coming to me", () => {
  const receipt = parseEmail(
    email({
      fromAddress: "support@pirateship.com",
      fromName: "Pirate Ship",
      subject: "Receipt for $7.03 payment to Pirate Ship",
      text: "Date Type Description Total Balance Saturday, 12/06/26 9:50 AM EST Label Dave Linger: 1 Label Batch -$7.03 -$7.03",
    }),
    { ownerName: "Dave Linger" },
  );
  assert.deepEqual(receipt.shipments.map((s) => [s.title, s.direction]), [["Label to you", "inbound"]]);
  const notice = parseEmail(
    email({
      fromAddress: "ship@pirateship.com",
      fromName: "Dave Linger",
      subject: "Your shipment is on its way!",
      text: "Dear Dave, We wanted to let you know that your package will ship on 12/08/26 via USPS Ground Advantage. Track: 9200969970001793158719",
    }),
    { ownerName: "Dave Linger" },
  );
  const s = notice.shipments[0]!;
  assert.equal(notice.parser, "pirateship-to-me");
  assert.deepEqual([s.direction, s.title, s.merchant], ["inbound", "Package to you", undefined]);
  // Someone else's name as the sender: still yours, from them.
  const named = parseEmail(email({ fromAddress: "ship@pirateship.com", fromName: "Pat Example", subject: "Your shipment is on its way!",
    text: "Dear Dave, your package will ship on 12/08/26. Track: 9200969970001793158719" }), { ownerName: "Dave Linger" });
  assert.deepEqual([named.shipments[0]?.direction, named.shipments[0]?.merchant], ["inbound", "Pat Example"]);
});

test("Informed Delivery digest: per-section status and ETA, never the digest date", () => {
  const pkg = (from: string, n: string, extra = "") => `<tr><td>FROM: ${from}</td></tr><tr><td>${n}</td></tr><tr><td>${n}</td></tr>${extra}`;
  const html = `<div>COMING TO YOU SOON</div><div>Wednesday 2 December 2026</div>
    <div>MAIL</div><div>Expected Today</div><div>2 item(s)</div><div>FROM: Sam's Club</div>
    <div>PACKAGES</div><div>Expected Today</div><div>0 item(s)</div><div>No packages are available to display.</div>
    <div>Expected 1-2 Days</div><div>1 item(s)</div>${pkg("", "9235322791205295525152", "<tr><td>Estimated Delivery on: Friday, Dec 04</td></tr>")}
    <div>Awaiting From Sender</div><div>2 item(s)</div>${pkg("TT WAREHOUSE 257", "9200969970001793158719")}${pkg("STAMPS . COM", "9400046709404526352321")}
    <div>Outbound</div><div>0 item(s)</div><div>Informed Delivery ® at Your Fingertips!</div>`;
  const r = parseEmail(email({
    fromAddress: "USPSInformeddelivery@email.informeddelivery.usps.com",
    fromName: "USPS Informed Delivery",
    subject: "Your Daily Digest for Wed, 12/2 is ready to view",
    text: "Informed Delivery(TM)\n\nToday's Deliveries: 12/02/2026\n\nYou can view your mailpieces online.",
    html,
    receivedAt: new Date("2026-12-02T12:56:58Z"),
  }));
  assert.equal(r.parser, "usps-informed-delivery");
  assert.equal(r.final, true);
  assert.deepEqual(r.shipments.map((s) => [s.trackingNumber, s.status, s.etaDate, s.merchant]), [
    ["9235322791205295525152", "in_transit", "2026-12-04", undefined],
    ["9200969970001793158719", "label_created", undefined, "TT WAREHOUSE 257"],
    ["9400046709404526352321", "label_created", undefined, undefined],
  ]);
});

test("numbers inside unrelated links aren't tracking numbers (TikTok's policy link)", () => {
  const text = `Your order is on the way!\n\nUSPS Standard shipping: 9200969970001793158719\n\nThe TikTok Buyer Policy\n<https://seller-us.tiktok.com/university/essay?knowledge_id=830155998921363>\napplies.`;
  assert.deepEqual(findTrackingNumbers(text, "").map((c) => c.number), ["9200969970001793158719"]);
  // Carrier links in the plain text still count.
  assert.deepEqual(findTrackingNumbers("Track: https://www.fedex.com/fedextrack/?trknbr=830155998921363", "").map((c) => c.number), ["830155998921363"]);
});

test("FedEx: the Tracking ID, not a Department number that passes a check digit", () => {
  const text = [
    "Tracking details", " Tracking ID", " 327439719584 ", " From", " E27 Space A Shipping Point", "Shipping Dept",
    " Service", " FedEx Home Delivery", " Reference", " 0043101141", " Department number", " 00000000002026007131",
    " Purchase order number", " DT802902",
  ].join("\n");
  assert.ok(!passesChecksum("fedex", "00000000002026007131")); // the trap: no longer passes as FedEx
  const withSubject = parseEmail(email({
    fromAddress: "TrackingUpdates@fedex.com", fromName: "FedEx Delivery Manager",
    subject: "Your shipment is on the way 327439719584", text,
  }));
  assert.deepEqual(withSubject.shipments.map((s) => s.trackingNumber), ["327439719584"]);
  // Even without the number in the subject, the labelled one wins and the department number is skipped.
  const noSubject = parseEmail(email({ fromAddress: "TrackingUpdates@fedex.com", subject: "Your shipment is on the way", text }));
  assert.deepEqual(noSubject.shipments.map((s) => s.trackingNumber), ["327439719584"]);
  assert.ok(!findTrackingNumbers(text, "").some((c) => c.number === "00000000002026007131"));
});

test("tracking site links: tracking_numbers=, and the USPS 420+ZIP label prefix", () => {
  const n = "9200190111222333444557"; // made up, valid check digit
  for (const prefix of ["42012345", "420123456789"]) {
    const link = `https://shop.narvar.com/shop/tracking/USPS?tracking_numbers=${prefix}${n}&origin_country=US`;
    assert.deepEqual(findTrackingNumbers(`Track it now <${link}>`, ""), [{ number: n, carrier: "usps", strong: true }], prefix);
  }
});

// Check digits for the shapes Peek's carrier notes spell out. Made-up numbers with computed check digits.
test("FedEx Ground Economy: 20 digits starting 6129/7489, checked with the USPS 92 put back", () => {
  assert.ok(passesChecksum("fedex", "61290000000000123454"));
  assert.ok(!passesChecksum("fedex", "61290000000000123455"));
  assert.ok(!passesChecksum("fedex", "00000000002026007131"), "any other 20 digits isn't FedEx's");
});

test("FedEx 96 Ground barcode: checked and tracked by its last 15 digits", () => {
  assert.ok(passesChecksum("fedex", "9612019123456789012343"));
  assert.ok(!passesChecksum("fedex", "9612019123456789012344"));
  assert.equal(trackingNumberFor("fedex", "9612019123456789012343"), "123456789012343");
  assert.equal(trackingNumberFor("fedex", "1000000000000000000000123456789012"), "123456789012");
  assert.deepEqual(findTrackingNumbers("Tracking number 9612019123456789012343", "").map((c) => [c.carrier, c.number]), [["fedex", "123456789012343"]]);
});

test("USPS 26-digit IMpb is recognised", () => {
  assert.deepEqual(detectCarriers("92055000000000000012345671"), ["usps"]);
  assert.ok(passesChecksum("usps", "92055000000000000012345671"));
  assert.ok(!passesChecksum("usps", "92055000000000000012345672"));
});

test("UPS: no K before ten digits", () => {
  assert.deepEqual(detectCarriers("K1234567890"), []);
  assert.deepEqual(detectCarriers("T1234567890"), ["ups"]);
});
