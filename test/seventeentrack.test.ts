// 17TRACK client and mapping, against response shapes from the v2.4 docs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mapTrackInfo, SeventeenTrack, SeventeenTrackError, QUOTA_EXHAUSTED } from "../src/carriers/seventeentrack.ts";

const item = {
  number: "1ZCF88J90351794276",
  carrier: 100002,
  track_info: {
    latest_status: { status: "InTransit", sub_status: "InTransit_Arrival", sub_status_descr: null },
    latest_event: { time_iso: "2026-12-01T09:12:00-05:00", description: "Arrived at Facility", location: "Columbus, OH, US", sub_status: "InTransit_Arrival" },
    time_metrics: { estimated_delivery_date: { source: "Official", from: "2026-12-03T00:00:00-05:00", to: "2026-12-03T23:59:00-05:00" } },
    tracking: {
      providers: [
        {
          provider: { key: 100002, name: "UPS" },
          events: [
            { time_iso: "2026-11-30T18:01:00-05:00", description: "Shipper created a label", location: "", sub_status: "InfoReceived" },
            { time_iso: "2026-12-01T09:12:00-05:00", description: "Arrived at Facility", location: "Columbus, OH, US", sub_status: "InTransit_Arrival" },
            { time_iso: "2026-12-01T09:12:00-05:00", description: "Arrived at Facility", location: "Columbus, OH, US", sub_status: "InTransit_Arrival" },
          ],
        },
      ],
    },
  },
};

test("maps 17TRACK track_info to a TrackingResult", () => {
  const r = mapTrackInfo("ups", "1ZCF88J90351794276", item)!;
  assert.equal(r.status, "in_transit");
  assert.equal(r.statusText, "In transit");
  assert.equal(r.etaDate, "2026-12-03");
  assert.equal(r.lastLocation, "Columbus, OH, US");
  assert.equal(r.events.length, 2, "duplicate events are dropped");
  assert.equal(r.events[0]!.description, "Arrived at Facility", "newest first");
  assert.equal(r.events[1]!.status, "label_created");
  assert.match(r.url, /ups\.com\/track\?tracknum=1ZCF88J90351794276/);
});

test("NotFound means no data yet; Delivered sets deliveredAt and drops the ETA", () => {
  assert.equal(mapTrackInfo("usps", "x", { track_info: { latest_status: { status: "NotFound" } } }), null);
  const delivered = structuredClone(item);
  delivered.track_info.latest_status.status = "Delivered";
  const r = mapTrackInfo("ups", "1ZCF88J90351794276", delivered)!;
  assert.equal(r.status, "delivered");
  assert.equal(r.etaDate, undefined);
  assert.equal(r.deliveredAt, "2026-12-01T09:12:00-05:00");
});

test("UPS stage-label copies are dropped; Loaded on Delivery Vehicle is out for delivery", () => {
  const ofd = structuredClone(item);
  ofd.track_info.tracking.providers[0]!.events.push(
    { time_iso: "2026-12-01T09:12:00-05:00", description: "On the Way, Arrived at Facility", location: "Columbus, OH, US", sub_status: "InTransit_Arrival" },
    { time_iso: "2026-12-02T02:09:40-05:00", description: "On the Way, Loaded on Delivery Vehicle", location: "Fairmont, WV, US", sub_status: "InTransit_Other" },
  );
  const r = mapTrackInfo("ups", "1ZCF88J90351794276", ofd)!;
  assert.deepEqual(r.events.map((e) => e.description), ["On the Way, Loaded on Delivery Vehicle", "Arrived at Facility", "Shipper created a label"]);
  assert.equal(r.events[0]!.status, "out_for_delivery");
  assert.equal(r.status, "out_for_delivery");
  assert.equal(r.statusText, "Out for delivery");
});

function fakeFetch(responses: Record<string, unknown>, calls: Array<{ path: string; body: any; token: string | null }>): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname.replace("/track/v2.4", "");
    calls.push({ path, body: JSON.parse(String(init?.body)), token: new Headers(init?.headers).get("17token") });
    return new Response(JSON.stringify(responses[path]), { status: 200 });
  }) as typeof fetch;
}

test("register: accepted, already registered, and quota exhausted", async () => {
  const calls: Array<{ path: string; body: any; token: string | null }> = [];
  const ok = new SeventeenTrack("k", fakeFetch({ "/register": { code: 0, data: { accepted: [{ number: "n", carrier: 21051 }], rejected: [] } } }, calls));
  assert.equal(await ok.register("usps", "9200969970001793158719"), "registered");
  assert.deepEqual(calls[0], { path: "/register", body: [{ number: "9200969970001793158719", carrier: 21051 }], token: "k" });

  const again = new SeventeenTrack("k", fakeFetch({ "/register": { code: 0, data: { accepted: [], rejected: [{ number: "n", error: { code: -18019901, message: "already" } }] } } }, calls));
  assert.equal(await again.register("usps", "n"), "already");

  const broke = new SeventeenTrack("k", fakeFetch({ "/register": { code: 0, data: { accepted: [], rejected: [{ number: "n", error: { code: QUOTA_EXHAUSTED, message: "quota" } }] } } }, calls));
  await assert.rejects(broke.register("usps", "n"), (e: unknown) => e instanceof SeventeenTrackError && e.code === QUOTA_EXHAUSTED);
});
