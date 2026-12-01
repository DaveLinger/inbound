// Updates the native apps push after reading a page on the device (today: Amazon order pages).
// Pure, so Node tests can run it. The server only ever receives these parsed fields: never page
// HTML, cookies or anything else from the app's browser session.
import { detectCarriers, normalizeTrackingNumber } from "../carriers/detect.ts";
import { passesChecksum } from "../carriers/checksum.ts";
import type { CarrierId, ShipmentStatus } from "../carriers/types.ts";

export const CLIENT_SOURCES = ["amazon"] as const;
export type ClientSource = (typeof CLIENT_SOURCES)[number];

/** Why an app couldn't read a package's page. */
export const CLIENT_ERRORS = ["signed_out", "challenge", "unreadable", "not_found"] as const;
export type ClientError = (typeof CLIENT_ERRORS)[number];

const STATUSES: ShipmentStatus[] = ["label_created", "in_transit", "out_for_delivery", "delivered", "exception", "unknown"];
const CARRIERS: CarrierId[] = ["ups", "fedex", "usps"];

export interface ClientEvent {
  timestamp: string; // ISO 8601
  status: ShipmentStatus;
  description: string;
  location: string | null;
}

export interface ClientUpdate {
  source: ClientSource;
  error?: ClientError;
  status?: ShipmentStatus;
  statusText?: string;
  etaDate?: string; // YYYY-MM-DD
  etaWindow?: string; // "11:00–15:00", 24-hour
  deliveredAt?: string;
  title?: string; // the real item name
  carrier?: CarrierId;
  trackingNumber?: string;
  trackUrl?: string;
  events: ClientEvent[];
}

const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
const isoish = (v: unknown) => typeof v === "string" && !Number.isNaN(Date.parse(v)) && /^\d{4}-\d{2}-\d{2}T/.test(v);

/** Validates and normalizes a client-update body. Returns the update, or a list of problems. */
export function parseClientUpdate(body: unknown): { update: ClientUpdate } | { errors: string[] } {
  const errors: string[] = [];
  if (!body || typeof body !== "object" || Array.isArray(body)) return { errors: ["body must be a JSON object"] };
  const b = body as Record<string, unknown>;

  const source = b.source as ClientSource;
  if (!CLIENT_SOURCES.includes(source)) errors.push(`source must be one of ${CLIENT_SOURCES.join(", ")}`);

  const u: ClientUpdate = { source, events: [] };

  if (b.error !== undefined) {
    if (!CLIENT_ERRORS.includes(b.error as ClientError)) errors.push(`error must be one of ${CLIENT_ERRORS.join(", ")}`);
    else u.error = b.error as ClientError;
  }
  if (b.status !== undefined) {
    if (!STATUSES.includes(b.status as ShipmentStatus)) errors.push(`status must be one of ${STATUSES.join(", ")}`);
    else u.status = b.status as ShipmentStatus;
  }
  u.statusText = str(b.status_text, 200);
  if (b.eta_date !== undefined && b.eta_date !== null) {
    if (typeof b.eta_date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(b.eta_date) || Number.isNaN(Date.parse(b.eta_date))) errors.push("eta_date must be YYYY-MM-DD");
    else u.etaDate = b.eta_date;
  }
  if (b.eta_window !== undefined && b.eta_window !== null) {
    const w = str(b.eta_window, 20);
    if (!w || !/^\d{1,2}:\d{2}\s*[–-]\s*\d{1,2}:\d{2}$/.test(w)) errors.push('eta_window must look like "11:00–15:00" (24-hour)');
    else u.etaWindow = w.replace(/\s*[–-]\s*/, "–");
  }
  if (b.delivered_at !== undefined && b.delivered_at !== null) {
    if (!isoish(b.delivered_at)) errors.push("delivered_at must be an ISO 8601 timestamp");
    else u.deliveredAt = new Date(b.delivered_at as string).toISOString();
  }
  u.title = str(b.title, 200);

  // A carrier number is only taken when it checks out, so a misread page can't attach junk.
  if (b.tracking_number !== undefined && b.tracking_number !== null) {
    const n = typeof b.tracking_number === "string" ? normalizeTrackingNumber(b.tracking_number) : "";
    const want = b.carrier as CarrierId | undefined;
    if (want !== undefined && !CARRIERS.includes(want)) errors.push(`carrier must be one of ${CARRIERS.join(", ")}`);
    const carrier = (want && CARRIERS.includes(want) ? [want] : detectCarriers(n)).find((c) => passesChecksum(c, n));
    if (!n || !carrier) errors.push("tracking_number isn't a valid UPS, FedEx or USPS number");
    else { u.trackingNumber = n; u.carrier = carrier; }
  }

  if (b.track_url !== undefined && b.track_url !== null) {
    const t = str(b.track_url, 1000);
    let ok = false;
    try { ok = !!t && new URL(t).protocol === "https:" && /(^|\.)amazon\.com$/i.test(new URL(t).hostname); } catch {}
    if (!ok) errors.push("track_url must be an https amazon.com URL");
    else u.trackUrl = t;
  }

  if (b.events !== undefined) {
    if (!Array.isArray(b.events)) errors.push("events must be an array");
    else if (b.events.length > 100) errors.push("events: at most 100");
    else b.events.forEach((e, i) => {
      const ev = e as Record<string, unknown>;
      const description = str(ev?.description, 300);
      if (!ev || !isoish(ev.timestamp) || !description) { errors.push(`events[${i}] needs an ISO timestamp and a description`); return; }
      const status = STATUSES.includes(ev.status as ShipmentStatus) ? (ev.status as ShipmentStatus) : "unknown";
      u.events.push({ timestamp: new Date(ev.timestamp as string).toISOString(), status, description, location: str(ev.location, 200) ?? null });
    });
  }

  // A delivered status needs no ETA; a delivery time implies delivered.
  if (u.deliveredAt && !u.status) u.status = "delivered";
  if (u.error && (u.status || u.etaDate || u.events.length || u.trackingNumber)) errors.push("an update reports either an error or data, not both");

  return errors.length ? { errors } : { update: u };
}
