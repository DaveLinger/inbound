// Page profiles and the server-side page reading (docs/page-profiles.md). The Amazon cases are the
// app's old AmazonParseTests, moved here with the rules: "now" is Tuesday, December 1, 2026, 3 PM New York.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { amazonDay, amazonHandoff, amazonUpdate, amazonUpdateEmpty, amazonWindow, parsePageRead, parsePageReads, toWebPage, type PageRead } from "../src/pages/read.ts";
import { PROFILES, profileForUrl, profilesTag } from "../src/pages/profiles.ts";
import { readWebPage } from "../src/carriers/web-read.ts";
import { parseClientUpdate } from "../src/worker/client-update.ts";

const TZ = "America/New_York";
const NOW = new Date("2026-12-01T20:00:00Z");
const TRACKER = "https://www.amazon.com/progress-tracker/package?orderId=113-1&shipmentId=Abc&packageIndex=0&ref_=x";

const read = (p: Partial<PageRead> & { fields?: PageRead["fields"] }): PageRead => ({
  profile: "amazon-tracker", version: 1, url: TRACKER, title: "Track package", fields: {}, rows: [], items: [], links: {}, wall: null, text: null, ...p,
});

test("profiles: ids unique, URLs find the right one", () => {
  assert.equal(new Set(PROFILES.map((p) => p.id)).size, PROFILES.length);
  assert.equal(profileForUrl(TRACKER)?.id, "amazon-tracker");
  assert.equal(profileForUrl("https://www.amazon.com/your-orders/order-details?orderID=111-0000000-0000001")?.id, "amazon-order");
  assert.equal(profileForUrl("https://tools.usps.com/go/TrackConfirmAction?tLabels=1")?.id, "usps");
  assert.equal(profileForUrl("https://www.ups.com/track?tracknum=1Z")?.id, "ups");
  assert.equal(profileForUrl("https://www.fedex.com/fedextrack/?trknbr=1")?.id, "fedex");
  assert.equal(profileForUrl("https://notamazon.com/x"), undefined);
  assert.equal(profileForUrl("not a url"), undefined);
  // Signed-in pages never press buttons or send page text.
  for (const p of PROFILES.filter((p) => p.match.host === "amazon.com")) {
    assert.equal(p.press, undefined, p.id);
    assert.equal(p.textWhenNoRows, undefined, p.id);
  }
  assert.match(profilesTag(), /^"p-.*amazon-tracker\.1/);
});

test("Amazon days, in the person's time zone", () => {
  assert.equal(amazonDay("Arriving today", NOW, TZ, false), "2026-12-01");
  assert.equal(amazonDay("Arriving tomorrow", NOW, TZ, false), "2026-12-02");
  assert.equal(amazonDay("Arriving Thursday", NOW, TZ, false), "2026-12-03");
  assert.equal(amazonDay("Delivered Sunday", NOW, TZ, true), "2026-11-29");
  assert.equal(amazonDay("Now expected December 4", NOW, TZ, false), "2026-12-04");
  assert.equal(amazonDay("Arriving Jan 3", NOW, TZ, false), "2027-01-03");
  assert.equal(amazonDay("Delivered Nov 28", NOW, TZ, true), "2026-11-28");
  assert.equal(amazonDay("Shipped", NOW, TZ, false), null);
  // 11 PM in New York is already tomorrow in UTC: "today" is still the 1st.
  assert.equal(amazonDay("Arriving today", new Date("2026-12-02T04:00:00Z"), TZ, false), "2026-12-01");
});

test("Amazon delivery windows", () => {
  assert.equal(amazonWindow("Arriving today between 11 AM and 3 PM"), "11:00–15:00");
  assert.equal(amazonWindow("7:30am - 11am"), "07:30–11:00");
  assert.equal(amazonWindow("12 PM – 4 PM"), "12:00–16:00");
  assert.equal(amazonWindow("Arriving today by 10 PM"), null);
});

test("Amazon: arriving", () => {
  const u = amazonUpdate([read({ fields: { primary: "Arriving Thursday", secondary: "Between 11 AM and 3 PM" } })], NOW, TZ);
  assert.equal(u.status, "in_transit");
  assert.equal(u.eta_date, "2026-12-03");
  assert.equal(u.eta_window, "11:00–15:00");
  assert.equal(u.track_url, "https://www.amazon.com/progress-tracker/package?orderId=113-1&shipmentId=Abc&packageIndex=0");
  assert.equal(u.delivered_at, undefined);
  assert.ok(!("errors" in parseClientUpdate(u)));
});

test("Amazon: delivered uses the delivered scan's time", () => {
  const u = amazonUpdate([read({
    fields: { primary: "Delivered today" },
    rows: [
      { day: "Tuesday, December 1", time: "1:42 PM", message: "Delivered", location: "Fairmont, WV" },
      { day: "Tuesday, December 1", time: "7:12 AM", message: "Out for delivery", location: "Fairmont, WV" },
    ],
  })], NOW, TZ);
  assert.equal(u.status, "delivered");
  assert.equal(u.delivered_at, "2026-12-01T18:42:00Z");
  assert.equal(u.eta_date, undefined);
  const events = u.events as { status?: string; timestamp: string }[];
  assert.equal(events.length, 2);
  assert.equal(events[1]!.status, "out_for_delivery");
  assert.equal(events[1]!.timestamp, "2026-12-01T12:12:00Z");
});

test("Amazon: the status line when there's no headline element", () => {
  const u = amazonUpdate([read({ fields: { statusLine: "Out for delivery" } })], NOW, TZ);
  assert.equal(u.status, "out_for_delivery");
  assert.equal(u.status_text, "Out for delivery");
});

test("Amazon: a box handed to a carrier", () => {
  assert.deepEqual(amazonHandoff("Shipped with UPS\nTracking ID: 1Z999AA10123456784"), { carrier: "ups", number: "1Z999AA10123456784" });
  assert.deepEqual(amazonHandoff("Delivery by USPS\nTracking ID: 9400408296489649831951"), { carrier: "usps", number: "9400408296489649831951" });
  assert.equal(amazonHandoff("Shipped with Amazon\nTracking ID: TBA123456789000"), null);
  assert.equal(amazonHandoff("Delivery groups\nTracking ID: 123456789012"), null); // "groups" isn't UPS
  const u = amazonUpdate([read({ fields: { primary: "Arriving tomorrow", handoff: "Shipped with UPS Tracking ID: 1Z999AA10123456784" } })], NOW, TZ);
  assert.equal(u.carrier, "ups");
  assert.equal(u.tracking_number, "1Z999AA10123456784");
});

test("Amazon: items, and the order page's beat the tracking page's", () => {
  const u = amazonUpdate([read({ fields: { primary: "Arriving tomorrow" }, items: [
    { name: "  DEWALT Titanium Drill Bit Set, 21-Piece  ", asin: "B00005RHPD", image: "https://m.media-amazon.com/images/I/abc.jpg" },
    { name: "Buy it again", asin: null, image: null },
    { name: "Gorilla Glue", asin: "SHORT", image: "https://evil.example.com/x.jpg" },
  ] })], NOW, TZ);
  const items = u.items as { name: string; asin?: string; image_url?: string }[];
  assert.equal(items.length, 2);
  assert.equal(items[0]!.name, "DEWALT Titanium Drill Bit Set, 21-Piece");
  assert.equal(items[0]!.image_url, "https://m.media-amazon.com/images/I/abc.jpg");
  assert.equal(items[1]!.asin, undefined);
  assert.equal(items[1]!.image_url, undefined);

  const order = read({ profile: "amazon-order", url: "https://www.amazon.com/your-orders/order-details?orderID=111", items: [{ name: "The Real Item", asin: "B000000001", image: null }] });
  const box = read({ fields: { primary: "Arriving Thursday" }, items: [{ name: "An ad that slipped through", asin: "B000000002", image: null }] });
  const both = amazonUpdate([order, box], NOW, TZ);
  assert.deepEqual((both.items as { name: string }[]).map((i) => i.name), ["The Real Item"]);
  assert.equal(both.eta_date, "2026-12-03");
  assert.equal(both.track_url, "https://www.amazon.com/progress-tracker/package?orderId=113-1&shipmentId=Abc&packageIndex=0");
});

test("Amazon: walls and empty pages", () => {
  assert.deepEqual(amazonUpdate([read({ wall: "signed_out" })], NOW, TZ), { source: "amazon", error: "signed_out" });
  assert.deepEqual(amazonUpdate([read({ wall: "challenge" })], NOW, TZ), { source: "amazon", error: "challenge" });
  assert.ok(amazonUpdateEmpty(amazonUpdate([read({})], NOW, TZ)));
  assert.ok(!amazonUpdateEmpty(amazonUpdate([read({ fields: { primary: "Arriving today" } })], NOW, TZ)));
});

test("reads are validated: sizes capped, junk refused", () => {
  assert.equal(parsePageRead(null), null);
  assert.equal(parsePageRead({ profile: "usps" }), null);
  const r = parsePageRead({ profile: "usps", version: 1, url: "https://tools.usps.com/x", fields: { eta: "x".repeat(5000), "bad key!": "y" }, rows: [{ date: 3 }], wall: "nope" })!;
  assert.equal(r.fields.eta!.length, 1500);
  assert.equal("bad key!" in r.fields, false);
  assert.equal(r.rows[0]!.date, null);
  assert.equal(r.wall, null);
  assert.equal(parsePageReads({ reads: [{ profile: "a", url: "https://x" }, { profile: "b" }] }), null);
  assert.equal(parsePageReads({ reads: [{ profile: "a", url: "https://x" }, { profile: "b", url: "https://y" }] })!.length, 2);
});

test("carrier reads go through the same parsers as before", () => {
  const usps = read({ profile: "usps", url: "https://tools.usps.com/go/TrackConfirmAction", fields: { eta: "THURSDAY 3 December 2026 by 9:00pm" }, rows: [
    { status: "On the Way", detail: "Arrived at USPS Facility", location: "PITTSBURGH PA DISTRIBUTION CENTER", date: "December 2, 2026 2:34 AM" },
    { status: null, detail: "Accepted at USPS Facility", location: "EDISON, NJ 08817", date: "December 1, 2026 4:25 PM" },
  ] });
  const r = readWebPage("usps", "9200190111222333444557", toWebPage(usps));
  assert.ok("result" in r);
  assert.equal(r.result.etaDate, "2026-12-03");
  assert.equal(r.result.events.length, 2);

  // UPS: date and time apart. FedEx: the day header plus each scan's time.
  const ups = toWebPage(read({ profile: "ups", rows: [{ date: "12/01/2026", time: "6:29 P.M.", status: "On the Way", detail: "Arrived at Facility", location: "Hodgkins, IL" }] }));
  assert.equal(ups.steps![0]!.date, "12/01/2026 6:29 P.M.");
  const fedex = toWebPage(read({ profile: "fedex", rows: [{ day: "Monday, 11/30/26", time: "1:36 PM", detail: "Picked up", location: "MEMPHIS, TN" }] }));
  assert.equal(fedex.steps![0]!.date, "Monday, 11/30/26 1:36 PM");
  const f = readWebPage("fedex", "123456789012", fedex);
  assert.ok("result" in f);
  assert.equal(f.result.events[0]!.timestamp, "2026-11-30T13:36:00");

  // No rows: the page text decides between a robot check and "not found".
  const blocked = readWebPage("usps", "9200190111222333444557", toWebPage(read({ profile: "usps", text: "Access Denied. Reference #18.abc" })));
  assert.deepEqual(blocked, { error: "challenge" });
});

test("the app's test fixture has the current profiles", () => {
  // The app's PageReaderTests run the real reader on made-up pages with these. To refresh:
  // node --import ./test/setup.mjs --input-type=module -e 'import { PROFILES } from "./src/pages/profiles.ts"; import { writeFileSync } from "node:fs"; writeFileSync("apps/Inbound/InboundTests/profiles.json", JSON.stringify({ profiles: PROFILES }, null, 1) + "\n");'
  const fixture = JSON.parse(readFileSync(join(import.meta.dirname, "../apps/Inbound/InboundTests/profiles.json"), "utf8"));
  assert.deepEqual(fixture, JSON.parse(JSON.stringify({ profiles: PROFILES })));
});
