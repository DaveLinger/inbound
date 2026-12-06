// 17TRACK (api.17track.net, v2.4): an aggregator used as a fallback when a
// carrier's own API is unavailable to us (UPS app on hold, USPS tracking
// access controls). Registering a number spends one quota credit, once; reading
// its tracking afterwards does not re-register it. New accounts get 200 credits
// one time, so the poller only registers numbers it can't track directly.
import { NOTICE } from "./pickup.ts";
import type { CarrierId, ShipmentStatus, TrackingEvent, TrackingResult } from "./types.ts";

const BASE = "https://api.17track.net/track/v2.4";

/** 17TRACK carrier codes (apicarrier.all.json `key`). */
export const SEVENTEEN_CARRIER: Record<CarrierId, number> = { ups: 100002, fedex: 100003, usps: 21051 };

const PUBLIC_URL: Record<CarrierId, (n: string) => string> = {
  ups: (n) => `https://www.ups.com/track?tracknum=${n}`,
  fedex: (n) => `https://www.fedex.com/fedextrack/?trknbr=${n}`,
  usps: (n) => `https://tools.usps.com/go/TrackConfirmAction?tLabels=${n}`,
};

// Error codes from the register/stop endpoints.
export const ALREADY_REGISTERED = -18019901;
export const QUOTA_EXHAUSTED = -18019908;
export const DAILY_LIMIT = -18019907;
/** Carrier refuses registrations for now (USPS since its 2026 access controls). */
export const CARRIER_NOT_REGISTRABLE = -18019911;

export class SeventeenTrackError extends Error {
  readonly code: number | undefined;
  readonly httpStatus: number | undefined;
  constructor(message: string, code?: number, httpStatus?: number) {
    super(`[17track] ${message}`);
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

/** Main status → ours. "Expired" means the carrier went quiet for a long time. */
const STATUS: Record<string, ShipmentStatus> = {
  NotFound: "unknown",
  InfoReceived: "label_created",
  InTransit: "in_transit",
  AvailableForPickup: "in_transit",
  OutForDelivery: "out_for_delivery",
  DeliveryFailure: "exception",
  Delivered: "delivered",
  Exception: "exception",
  Expired: "unknown",
};

const STATUS_TEXT: Record<string, string> = {
  NotFound: "Not found yet",
  InfoReceived: "Label created",
  InTransit: "In transit",
  AvailableForPickup: "Available for pickup",
  OutForDelivery: "Out for delivery",
  DeliveryFailure: "Delivery attempt failed",
  Delivered: "Delivered",
  Exception: "Delivery exception",
  Expired: "No recent updates",
};

/** "InTransit_Arrival" or "Delivered_Other" → our status. */
function statusOf(subOrMain: string | undefined): ShipmentStatus {
  if (!subOrMain) return "unknown";
  return STATUS[subOrMain.split("_")[0]!] ?? "unknown";
}

/** 17TRACK files UPS's "Loaded on Delivery Vehicle" under InTransit; it means out for delivery. */
const OUT_FOR_DELIVERY = /out for delivery|loaded on delivery vehicle/i;

/**
 * UPS scans often arrive twice: plain ("Arrived at Facility") and with UPS's stage label in
 * front ("On the Way, Arrived at Facility"). Keeps the plain one.
 */
function dropStageCopies(events: TrackingEvent[]): TrackingEvent[] {
  return events.filter((e) => !events.some((o) =>
    o !== e && o.timestamp === e.timestamp && o.location === e.location && o.description.length < e.description.length && e.description.endsWith(`, ${o.description}`)));
}

interface SeventeenEvent {
  time_iso?: string | null;
  time_utc?: string | null;
  description?: string | null;
  location?: string | null;
  sub_status?: string | null;
  stage?: string | null;
}

/** Turns one `data.accepted[]` item (gettrackinfo or a webhook push) into a TrackingResult. */
export function mapTrackInfo(carrier: CarrierId, number: string, item: any): TrackingResult | null {
  const info = item?.track_info;
  const main: string | undefined = info?.latest_status?.status;
  if (!info || !main || main === "NotFound") return null;

  const seen = new Set<string>();
  const events: TrackingEvent[] = [];
  for (const provider of info.tracking?.providers ?? []) {
    for (const e of (provider?.events ?? []) as SeventeenEvent[]) {
      const timestamp = e.time_iso ?? e.time_utc ?? "";
      const description = e.description?.trim() ?? "";
      const key = `${timestamp}|${description}`;
      if (!timestamp || seen.has(key)) continue;
      seen.add(key);
      events.push({
        timestamp,
        status: OUT_FOR_DELIVERY.test(description) ? "out_for_delivery"
          // "The package will be delivered to your Access Point": a heads-up, filed under Delivered.
          : NOTICE.test(description) && /^Delivered|^AvailableForPickup/.test(e.sub_status ?? "") ? "in_transit"
          : statusOf(e.sub_status ?? undefined),
        description,
        location: e.location?.trim() || undefined,
        carrierCode: e.sub_status ?? undefined,
      });
    }
  }
  // Newest first, like the direct adapters.
  const kept = dropStageCopies(events).sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));

  let status = STATUS[main] ?? "unknown";
  const loaded = status === "in_transit" && kept[0]?.status === "out_for_delivery";
  if (loaded) status = "out_for_delivery";
  const latest: SeventeenEvent | null = info.latest_event ?? null;
  const eta: string | undefined = info.time_metrics?.estimated_delivery_date?.from ?? undefined;
  return {
    carrier,
    trackingNumber: number,
    status,
    statusText: loaded ? "Out for delivery" : info.latest_status?.sub_status_descr || STATUS_TEXT[main] || main,
    etaDate: status === "delivered" || !eta ? undefined : eta.slice(0, 10),
    deliveredAt: status === "delivered" ? (latest?.time_iso ?? kept[0]?.timestamp) : undefined,
    lastLocation: latest?.location?.trim() || kept[0]?.location,
    events: kept,
    url: PUBLIC_URL[carrier](number),
    raw: item,
  };
}

export class SeventeenTrack {
  private readonly key: string;
  private readonly fetchImpl: typeof fetch;

  // Workers throw "Illegal invocation" if the global fetch is called as a method
  // of another object, so the default wraps it instead of storing it directly.
  constructor(key: string, fetchImpl: typeof fetch = (input, init) => fetch(input, init)) {
    this.key = key;
    this.fetchImpl = fetchImpl;
  }

  private async call(path: string, body: unknown): Promise<any> {
    const res = await this.fetchImpl(`${BASE}${path}`, {
      method: "POST",
      headers: { "17token": this.key, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let json: any;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      throw new SeventeenTrackError(`${path}: HTTP ${res.status}, non-JSON body`, undefined, res.status);
    }
    if (!res.ok || json?.code !== 0) {
      throw new SeventeenTrackError(`${path}: HTTP ${res.status}, code ${json?.code}`, json?.code, res.status);
    }
    const err = json.data?.errors?.[0];
    if (err) throw new SeventeenTrackError(`${path}: ${err.message}`, err.code, res.status);
    return json.data;
  }

  /** Spends one credit unless the number is already registered on this account. */
  async register(carrier: CarrierId, number: string): Promise<"registered" | "already"> {
    const data = await this.call("/register", [{ number, carrier: SEVENTEEN_CARRIER[carrier] }]);
    if (data?.accepted?.length) return "registered";
    const e = data?.rejected?.[0]?.error;
    if (e?.code === ALREADY_REGISTERED) return "already";
    throw new SeventeenTrackError(e?.message ?? "register rejected", e?.code);
  }

  /** Null until 17TRACK has fetched something from the carrier. */
  async track(carrier: CarrierId, number: string): Promise<TrackingResult | null> {
    const data = await this.call("/gettrackinfo", [{ number, carrier: SEVENTEEN_CARRIER[carrier] }]);
    const item = data?.accepted?.[0];
    if (!item) {
      const e = data?.rejected?.[0]?.error;
      throw new SeventeenTrackError(e?.message ?? "gettrackinfo rejected", e?.code);
    }
    return mapTrackInfo(carrier, number, item);
  }

  async quota(): Promise<{ total: number; used: number; remaining: number }> {
    const d = await this.call("/getquota", []);
    return { total: d?.quota_total ?? 0, used: d?.quota_used ?? 0, remaining: d?.quota_remain ?? 0 };
  }
}

/** Reads SEVENTEEN_TRACK_KEY from a Worker Env or process.env. */
export function seventeenTrackFrom(envObj: object): SeventeenTrack | undefined {
  const key = (envObj as Record<string, unknown>).SEVENTEEN_TRACK_KEY;
  return typeof key === "string" && key ? new SeventeenTrack(key) : undefined;
}
