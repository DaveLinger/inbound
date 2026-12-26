// Amazon tracking links from emails, and the native apps' client-update payloads.
import assert from "node:assert/strict";
import { test } from "node:test";
import { amazonShipmentId, amazonTrackUrl, parseEmail, referenceDate, type InboundEmail } from "../src/ingest/parse.ts";
import { dropRepeatedName, parseClientUpdate, titleFromItems } from "../src/worker/client-update.ts";

const email = (p: Partial<InboundEmail>): InboundEmail => ({
  envelopeFrom: "someone+caf_=pkg@gmail.com",
  to: "pkg@track.linger.dev",
  fromAddress: "shipment-tracking@amazon.com",
  fromName: "Amazon.com",
  subject: "",
  text: "",
  html: "",
  receivedAt: new Date("2026-11-28T03:28:25Z"),
  ...p,
});

// Modeled on a real "Shipped" email (order and shipment ids changed).
const SHIPPED = `Dave, your package was shipped!
Arriving Monday
Dave - FAIRMONT, WV
Order #
113-1111111-2222222
Track package
https://www.amazon.com/progress-tracker/package?_encoding=UTF8&orderId=113-1111111-2222222&packageIndex=0&shipmentId=NffL3n890&vt=NOTIFICATIONS&ref_=p_btn_fed_track_package`;

test("Amazon track links keep only orderId, shipmentId and packageIndex", () => {
  assert.equal(
    amazonTrackUrl(SHIPPED),
    "https://www.amazon.com/progress-tracker/package?orderId=113-1111111-2222222&shipmentId=NffL3n890&packageIndex=0",
  );
  // HTML-escaped ampersands, as in the HTML part.
  assert.equal(
    amazonTrackUrl('<a href="https://www.amazon.com/progress-tracker/package?orderId=113-1&amp;shipmentId=Abc&amp;packageIndex=1&amp;ref_=x">'),
    "https://www.amazon.com/progress-tracker/package?orderId=113-1&shipmentId=Abc&packageIndex=1",
  );
  assert.equal(amazonShipmentId("https://www.amazon.com/progress-tracker/package?orderId=113-1&shipmentId=Abc&packageIndex=1"), "Abc");
  // Amazon Shipping links are kept whole.
  const ship = "https://track.amazon.com/tracking/9361051443276918372070?redirectionSource=EMAIL&ato=Oe9Za";
  assert.equal(amazonTrackUrl(`Track and Manage package (${ship})`), ship);
  // An order page alone names no shipment.
  assert.equal(amazonTrackUrl("https://www.amazon.com/your-orders/order-details?orderID=113-9819398-9853002"), undefined);
});

test("a shipped email carries its track link; other senders' links are ignored", () => {
  const r = parseEmail(email({ subject: "Shipped 1 item: Electrical Accessories", text: SHIPPED }), { ownerName: "Dave Linger" });
  assert.equal(r.shipments[0]?.orderNumber, "113-1111111-2222222");
  assert.match(r.shipments[0]?.trackUrl ?? "", /shipmentId=NffL3n890/);
  const fwd = parseEmail(
    email({
      fromAddress: "dave@example.com",
      fromName: "Dave",
      subject: "Fwd: Shipped 1 item: Electrical Accessories",
      text: "---------- Forwarded message ---------\nFrom: Amazon.com <shipment-tracking@amazon.com>\nDate: Fri, Nov 27, 2026\nSubject: Shipped 1 item\n\n" + SHIPPED,
    }),
    { ownerName: "Dave Linger" },
  );
  assert.match(fwd.shipments[0]?.trackUrl ?? "", /shipmentId=NffL3n890/);
  const other = parseEmail(email({ fromAddress: "store@example.com", fromName: "Store", subject: "Your order has shipped", text: SHIPPED }));
  assert.equal(other.shipments[0]?.trackUrl, undefined);
});

test("a hand-forwarded Amazon email: redirect links unwrap, and today means the original's day", () => {
  const dest = "https://www.amazon.com/progress-tracker/package?_encoding=UTF8&orderId=113-9045958-3058633&packageIndex=0&shipmentId=Nt0W9TdcS&vt=NOTIFICATIONS";
  const wrapped = `https://www.amazon.com/gp/r.html?C=2C6&K=3AI&U=${encodeURIComponent(dest)}&H=1YN`;
  const text = [
    "Dave", "", "---------- Forwarded message ---------",
    "From: Amazon.com <shipment-tracking@amazon.com>",
    "Date: Tue, Nov 24, 2026 at 12:40 AM",
    "Subject: Shipped 1 item: Household Supplies", "",
    "Arriving today", "1 item: Household Supplies", "Order # 113-9045958-3058633",
    // Gmail's plain text can break a long link across lines.
    `Track package <${wrapped.slice(0, 60)}\n${wrapped.slice(60)}>`,
  ].join("\n");
  const fwd = email({
    envelopeFrom: "dave@example.com", fromAddress: "dave@example.com", fromName: "Dave",
    subject: "Fwd: Shipped 1 item: Household Supplies", text, receivedAt: new Date("2026-12-01T22:09:45Z"),
  });
  assert.equal(referenceDate(fwd).toISOString().slice(0, 10), "2026-11-24");
  const s = parseEmail(fwd).shipments[0]!;
  assert.equal(s.trackUrl, "https://www.amazon.com/progress-tracker/package?orderId=113-9045958-3058633&shipmentId=Nt0W9TdcS&packageIndex=0");
  assert.equal(s.etaDate, "2026-11-24");
});

test("client updates: a full Amazon reading", () => {
  const r = parseClientUpdate({
    source: "amazon",
    status: "out_for_delivery",
    status_text: "Out for delivery",
    eta_date: "2026-12-02",
    eta_window: "11:00 - 15:00",
    title: "  Klein Tools 32500 Multi-Bit Screwdriver  ",
    track_url: "https://www.amazon.com/progress-tracker/package?orderId=113-1&shipmentId=Abc&packageIndex=0",
    events: [{ timestamp: "2026-12-02T07:12:00-05:00", status: "out_for_delivery", description: "Out for delivery", location: "Fairmont, WV" }],
  });
  assert.ok("update" in r);
  const u = r.update;
  assert.equal(u.etaWindow, "11:00–15:00");
  assert.equal(u.title, "Klein Tools 32500 Multi-Bit Screwdriver");
  assert.equal(u.events[0]?.timestamp, "2026-12-02T12:12:00.000Z");
});

test("client updates: a carrier hand-off only takes valid numbers", () => {
  const ok = parseClientUpdate({ source: "amazon", tracking_number: "1Z999AA10123456784" });
  assert.ok("update" in ok && ok.update.carrier === "ups" && ok.update.trackingNumber === "1Z999AA10123456784");
  const bad = parseClientUpdate({ source: "amazon", tracking_number: "TBA123456789000" });
  assert.ok("errors" in bad);
});

test("client updates: delivered time implies delivered; errors are reported alone", () => {
  const d = parseClientUpdate({ source: "amazon", delivered_at: "2026-12-02T16:40:00Z" });
  assert.ok("update" in d && d.update.status === "delivered");
  const e = parseClientUpdate({ source: "amazon", error: "signed_out" });
  assert.ok("update" in e && e.update.error === "signed_out");
  assert.ok("errors" in parseClientUpdate({ source: "amazon", error: "signed_out", status: "delivered" }));
});

test("client updates: bad input is refused with reasons", () => {
  const r = parseClientUpdate({ source: "ebay", eta_date: "Monday", track_url: "https://evil.example.com/x", events: [{ description: "x" }] });
  assert.ok("errors" in r);
  assert.equal(r.errors.length, 4);
  assert.ok("errors" in parseClientUpdate(null));
});

test("items: titles come from Amazon's own item names, trimmed at the first separator", () => {
  const long = "Klein Tools 32500 11-in-1 Multi-Bit Screwdriver / Nut Driver, Impact Rated, 8 Bits";
  assert.equal(titleFromItems([{ name: long, quantity: 1 }]), "Klein Tools 32500 11-in-1 Multi-Bit Screwdriver / Nut Driver");
  assert.equal(
    titleFromItems([{ name: "Amazon Basics AA Batteries (48 Count)", quantity: 2 }, { name: "Scotch Tape", quantity: 1 }]),
    "2 × Amazon Basics AA Batteries + 1 more",
  );
  // A separator too early doesn't leave a useless stub.
  assert.equal(titleFromItems([{ name: "USB-C, 6ft", quantity: 1 }]), "USB-C, 6ft");
  assert.equal(titleFromItems([]), undefined);
});

test("items: validated, and they name the package when no title is sent", () => {
  const r = parseClientUpdate({
    source: "amazon",
    items: [
      { name: "DEWALT Titanium Drill Bit Set, 21-Piece (DW1361)", quantity: 1, image_url: "https://m.media-amazon.com/images/I/71abc.jpg", asin: "B00005RHPD" },
      { name: "Gorilla Glue", quantity: "2" },
    ],
  });
  assert.ok("update" in r);
  assert.equal(r.update.items?.length, 2);
  assert.equal(r.update.items?.[1]?.quantity, 2);
  assert.equal(r.update.title, "DEWALT Titanium Drill Bit Set + 1 more");
  // An explicit title wins.
  const t = parseClientUpdate({ source: "amazon", title: "Drill bits", items: [{ name: "DEWALT bits" }] });
  assert.ok("update" in t && t.update.title === "Drill bits");
  const bad = parseClientUpdate({ source: "amazon", items: [{ name: "x", image_url: "https://evil.example.com/a.jpg" }, { quantity: 1 }, { name: "y", asin: "nope" }] });
  assert.ok("errors" in bad && bad.errors.length === 3);
});

test("client update: an Amazon ad read as an item never names the package", () => {
  const r = parseClientUpdate({ source: "amazon", title: "Sponsored Ad", items: [{ name: "Sponsored Ad", asin: "B0DX745P9X" }, { name: "Megapro 4-in-1 Screwdriver" }] });
  assert.ok("update" in r);
  if (!("update" in r)) return;
  assert.deepEqual(r.update.items?.map((i) => i.name), ["Megapro 4-in-1 Screwdriver"]);
  assert.equal(r.update.title, "Megapro 4-in-1 Screwdriver");
  const only = parseClientUpdate({ source: "amazon", items: [{ name: "Sponsored Ad" }] });
  assert.ok("update" in only && only.update.title === undefined && only.update.items?.length === 0);
});

test("an item name followed by Amazon's shortened copy of it is read once", () => {
  const full = "Test 3D Printer Filament 1.75mm, 1kg (Black) | Tough, Great for Outdoor Parts";
  assert.equal(dropRepeatedName(full + "Test 3D Printer Filament 1.75mm, 1kg (Black) | Tough, Gre…"), full);
  assert.equal(dropRepeatedName(full), full);
  assert.equal(dropRepeatedName("Pack of 2 Pack of 2"), "Pack of 2 Pack of 2"); // too short to tell
});
