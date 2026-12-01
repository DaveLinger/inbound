import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDeliveriesExport } from "../src/ingest/deliveries-import.ts";

const NOW = new Date("2026-12-01T18:00:00Z");
const pkg = (over: Record<string, unknown> = {}, data: Record<string, unknown> = {}, p: Record<string, unknown> = {}) => ({
  archived: false,
  markedComplete: false,
  removed: false,
  uuid: "U1",
  no: "1ZXCX3FS0312377433",
  from: "www.ups.com",
  name: "Open bottles",
  modified: 1795795109.4,
  data: { statusChangedDate: 1795795110, refreshDate: 1796086239, url: "https://ups.example", packages: [{ dateString: "", deliveredDateString: "", ...p }], ...data },
  ...over,
});

test("active package: the date is an ETA, not a delivery", () => {
  const [r] = parseDeliveriesExport([pkg({}, {}, { dateString: "2026-12-03", deliveredDateString: "2026-12-03" })], NOW);
  assert.equal(r!.carrier, "ups");
  assert.equal(r!.status, "unknown");
  assert.equal(r!.etaDate, "2026-12-03");
  assert.equal(r!.archived, false);
  assert.equal(r!.createdAt, "2026-11-27T15:58:29.400Z");
});

test("archived package with a past date is delivered history", () => {
  const [r] = parseDeliveriesExport([pkg({ archived: true, modified: 1700000000 }, { statusChangedDate: 1699000000 }, { deliveredDateString: "2023-11-03" })], NOW);
  assert.equal(r!.status, "delivered");
  assert.equal(r!.deliveredAt, "2023-11-03T12:00:00.000Z");
  assert.equal(r!.etaDate, null);
  assert.equal(r!.archivedAt, new Date(1700000000_000).toISOString());
  assert.ok(r!.createdAt < "2023-11-04");
});

test("removed rows are skipped; marketing brackets come off names; carrier detected without a host", () => {
  const rows = parseDeliveriesExport(
    [pkg({ removed: true }), pkg({ uuid: "U2", name: "【Black Friday】VEVOR", from: "", no: "327439719584" })],
    NOW,
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.title, "VEVOR");
  assert.equal(rows[0]!.carrier, "fedex");
});

test("rejects non-exports", () => {
  assert.throws(() => parseDeliveriesExport({ nope: 1 }));
});
