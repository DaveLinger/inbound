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
