import assert from "node:assert/strict";
import { test } from "node:test";
import { eventMs } from "../src/worker/db.ts";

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
