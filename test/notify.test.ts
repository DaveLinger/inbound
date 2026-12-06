import assert from "node:assert/strict";
import { test } from "node:test";
import { compose, detect, detectAmazon, inQuietHours, parsePrefs, wants, windowText, type DevicePrefs, type ShipmentLike } from "../src/worker/notify-core.ts";

const ship = (o: Partial<ShipmentLike> = {}): ShipmentLike => ({
  id: "a",
  title: "Magna-Tiles",
  status: "in_transit",
  eta_date: "2026-12-03",
  eta_window: null,
  status_text: null,
  direction: "inbound",
  merchant: "Amazon",
  created_via: "email",
  archived_at: null,
  ...o,
});

const prefs = (o: Partial<DevicePrefs> = {}): DevicePrefs => ({
  events: ["shipped", "outForDelivery", "delivered", "problem", "dateChanged", "amazon"],
  known: null,
  outgoing: false,
  combine: true,
  quiet: null,
  timeZone: "America/New_York",
  ...o,
});

// Wednesday 2 Dec 2026, 10:00 in New York.
const NOW = new Date("2026-12-02T15:00:00Z");

test("status changes become the right events", () => {
  assert.equal(detect(ship({ status: "out_for_delivery" }), { status: "in_transit", eta_date: "2026-12-03" })?.kind, "outForDelivery");
  assert.equal(detect(ship({ status: "delivered" }), { status: "out_for_delivery", eta_date: "2026-12-03" })?.kind, "delivered");
  assert.equal(detect(ship({ status: "exception" }), { status: "in_transit", eta_date: "2026-12-03" })?.kind, "problem");
  assert.equal(detect(ship(), { status: "label_created", eta_date: "2026-12-03" })?.kind, "shipped");
  // Back from out for delivery to in transit isn't news.
  assert.equal(detect(ship(), { status: "out_for_delivery", eta_date: "2026-12-03" }), null);
});

test("a moved date is news, a first date isn't", () => {
  const e = detect(ship({ eta_date: "2026-12-04" }), { status: "in_transit", eta_date: "2026-12-03" });
  assert.equal(e?.kind, "dateChanged");
  assert.equal(e?.prevEta, "2026-12-03");
  assert.equal(detect(ship(), { status: "in_transit", eta_date: null }), null);
});

test("new packages: only from email, never archived ones", () => {
  assert.equal(detect(ship(), undefined)?.kind, "newPackage");
  assert.equal(detect(ship({ created_via: "app" }), undefined), null);
  assert.equal(detect(ship({ archived_at: "2026-12-01" }), { status: "label_created", eta_date: null }), null);
});

test("amazon only when it starts needing you", () => {
  assert.equal(detectAmazon("signed_out", "signed_in")?.kind, "amazon");
  assert.equal(detectAmazon("signed_out", "signed_out"), null);
  assert.equal(detectAmazon("signed_in", "signed_out"), null);
});

test("outgoing packages need the outgoing switch", () => {
  const e = detect(ship({ direction: "outbound", status: "delivered" }), { status: "in_transit", eta_date: null })!;
  assert.equal(wants(prefs(), e), false);
  assert.equal(wants(prefs({ outgoing: true }), e), true);
  assert.equal(wants(prefs({ events: ["outForDelivery"] }), e), false);
});

test("one package: its title and what happened", () => {
  const e = detect(ship({ status: "out_for_delivery", eta_window: "11:20 AM – 3:20 PM" }), { status: "in_transit", eta_date: null })!;
  assert.deepEqual(
    compose([e], prefs(), NOW).map((m) => [m.title, m.body]),
    [["Magna-Tiles", "Out for delivery · 11:20am–3:20pm"]],
  );
  const d = detect(ship({ eta_date: "2026-12-05" }), { status: "in_transit", eta_date: "2026-12-03" })!;
  assert.equal(compose([d], prefs(), NOW)[0]!.body, "Now arriving Saturday (was tomorrow)");
});

test("buttons: Archive on delivered, Open on other package news, none on summaries", () => {
  const was = { status: "in_transit", eta_date: null };
  const one = (status: string) => compose([detect(ship({ status: status as never }), was)!], prefs(), NOW)[0]!.category;
  assert.equal(one("delivered"), "delivered");
  assert.equal(one("out_for_delivery"), "package");
  assert.equal(one("exception"), "package");
  const two = ["a", "b"].map((id) => detect(ship({ id, status: "delivered" }), was)!);
  assert.equal(compose(two, prefs(), NOW)[0]!.category, undefined);
});

test("combine: one summary, problems still on their own", () => {
  const ofd = (id: string, title: string) => detect(ship({ id, title, status: "out_for_delivery" }), { status: "in_transit", eta_date: null })!;
  const three = [ofd("a", "Magna-Tiles"), ofd("b", "Screwdrivers"), ofd("c", "Slippers")];
  assert.deepEqual(
    compose(three, prefs(), NOW).map((m) => [m.title, m.body]),
    [["3 packages out for delivery", "Magna-Tiles, Screwdrivers, Slippers"]],
  );
  const problem = detect(ship({ id: "d", title: "Wrench", status: "exception", status_text: "Delivery attempted" }), { status: "in_transit", eta_date: null })!;
  const mixed = compose([...three.slice(0, 2), problem, detect(ship({ id: "e", title: "Bourbon", status: "delivered" }), { status: "out_for_delivery", eta_date: null })!], prefs(), NOW);
  assert.deepEqual(
    mixed.map((m) => [m.title, m.body]),
    [
      ["Wrench", "Delivery attempted"],
      ["3 package updates", "Out for delivery: Magna-Tiles\nOut for delivery: Screwdrivers\nDelivered: Bourbon"],
    ],
  );
  assert.equal(compose(three, prefs({ combine: false }), NOW).length, 3);
});

test("a package that changed twice while held keeps only its latest news", () => {
  const a1 = detect(ship({ status: "out_for_delivery" }), { status: "in_transit", eta_date: null })!;
  const a2 = detect(ship({ status: "delivered" }), { status: "out_for_delivery", eta_date: null })!;
  assert.deepEqual(compose([a1, a2], prefs(), NOW).map((m) => m.body), ["Delivered"]);
});

test("quiet hours wrap past midnight in the device's time zone", () => {
  const p = prefs({ quiet: { start: 22 * 60, end: 7 * 60 } });
  assert.equal(inQuietHours(p, new Date("2026-12-02T04:00:00Z")), true); // 23:00 NY
  assert.equal(inQuietHours(p, new Date("2026-12-02T11:30:00Z")), true); // 06:30 NY
  assert.equal(inQuietHours(p, new Date("2026-12-02T12:30:00Z")), false); // 07:30 NY
  assert.equal(inQuietHours(prefs(), new Date("2026-12-02T04:00:00Z")), false);
});

test("prefs from the app are checked", () => {
  const p = parsePrefs({ events: ["delivered", "bogus"], quiet: { start: 1320, end: 9999 }, timeZone: "Not/AZone" })!;
  assert.deepEqual(p.events, ["delivered"]);
  assert.equal(p.quiet, null);
  assert.equal(p.timeZone, "UTC");
  assert.equal(p.combine, true);
  assert.equal(parsePrefs(null), null);
});

test("delivery windows read short", () => {
  assert.equal(windowText("12:00–16:00"), "12–4pm");
  assert.equal(windowText("12:00 PM – 4:00 PM"), "12–4pm");
  assert.equal(windowText("09:30-13:00"), "9:30am–1pm");
  assert.equal(windowText("11:20 AM – 3:20 PM"), "11:20am–3:20pm");
  assert.equal(windowText("8:00–10:00"), "8–10am");
  assert.equal(windowText("11-2pm"), "11am–2pm");
  assert.equal(windowText("18:00–21:00"), "6–9pm");
  assert.equal(windowText("By end of day"), "By end of day");
  assert.equal(windowText("12-4"), "12-4");
});
