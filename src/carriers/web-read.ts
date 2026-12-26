// Carrier tracking pages, read by the native apps when the carrier's API isn't available to us
// (USPS only tracks labels from your own Mailer ID for free; UPS refuses personal accounts) and
// 17TRACK can't help either. The app's page script sends the
// page's raw strings; everything that interprets them lives here, so a wording change on the
// carrier's side is a server deploy, not an app update. Pure, so the Node tests can run it.
import { mapText, uspsTrackUrl } from "./usps.ts";
import type { CarrierId, ShipmentStatus, TrackingEvent, TrackingResult } from "./types.ts";
import { saysDelivered, saysDeliveryFailed } from "./wording.ts";

/** Carriers the apps can check on the carrier's own website. */
export const WEB_CARRIERS: CarrierId[] = ["usps", "ups", "fedex"];

export function webTrackUrl(carrier: CarrierId, n: string): string {
  const q = encodeURIComponent(n);
  if (carrier === "ups") return `https://www.ups.com/track?tracknum=${q}&loc=en_US&requester=ST/trackdetails`;
  if (carrier === "fedex") return `https://www.fedex.com/fedextrack/?trknbr=${q}`;
  return uspsTrackUrl(n);
}

/** One scan row as the page shows it. */
export interface WebStep {
  status?: string | null;
  detail?: string | null;
  location?: string | null;
  date?: string | null;
}

/** What the app's page script sends. */
export interface WebPage {
  url?: string | null;
  title?: string | null;
  steps?: WebStep[] | null;
  /** USPS: the expected-delivery line. UPS: the estimated or delivered section. FedEx: the shipment overview. */
  eta?: string | null;
  /** The page's headline status ("On the Way", "Delivered"), when it has one. */
  headline?: string | null;
  summary?: string | null;
  /** The start of the page's visible text, for spotting robot checks and "not found". */
  text?: string | null;
}

export type WebReadError = "challenge" | "not_found" | "unreadable";

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const month = (m: string) => {
  const i = MONTHS.findIndex((x) => x.startsWith(m.toLowerCase().slice(0, 3)));
  return i < 0 ? null : String(i + 1).padStart(2, "0");
};
const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

/** "November 24, 2026 2:32 PM" (or just the date) → local time with no offset, as the API adapters store it. */
export function parseUspsDate(s: string | null | undefined): string | null {
  const m = /([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})(?:,?\s+(\d{1,2}):(\d{2})\s*([ap])\.?m\.?)?/i.exec(clean(s));
  if (!m) return null;
  const mo = month(m[1]!);
  if (!mo) return null;
  let h = 0;
  if (m[4]) {
    h = Number(m[4]) % 12;
    if (m[6]!.toLowerCase() === "p") h += 12;
  }
  return `${m[3]}-${mo}-${m[2]!.padStart(2, "0")}T${String(h).padStart(2, "0")}:${m[5] ?? "00"}:00`;
}

/** "THURSDAY 3 December 2026 by 9:00pm" → 2026-12-03. Also takes "December 3, 2026". */
export function parseUspsEta(s: string | null | undefined): string | null {
  const t = clean(s);
  let m = /(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/.exec(t);
  if (m && month(m[2]!)) return `${m[3]}-${month(m[2]!)}-${m[1]!.padStart(2, "0")}`;
  m = /([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})/.exec(t);
  if (m && month(m[1]!)) return `${m[3]}-${month(m[1]!)}-${m[2]!.padStart(2, "0")}`;
  return null;
}

const CHALLENGE = /access denied|request unsuccessful|unusual (traffic|activity)|are you a robot|verify (that )?you are (a )?human|captcha|reference #\s*\d/i;
const NOT_FOUND = /status not available|not yet in system|could not locate|tracking number (is )?(invalid|not found)|label created, not yet/i;

/** Reads a USPS tracking page. Returns the tracking result, or why it couldn't. */
export function readUspsPage(trackingNumber: string, page: WebPage): { result: TrackingResult } | { error: WebReadError } {
  const text = clean(page.text).slice(0, 5000);
  const steps = (page.steps ?? []).filter((s) => clean(s.detail) || clean(s.status));
  if (!steps.length) {
    if (CHALLENGE.test(text) || CHALLENGE.test(clean(page.title))) return { error: "challenge" };
    if (NOT_FOUND.test(text)) return { error: "not_found" };
    return { error: "unreadable" };
  }
  const events: TrackingEvent[] = [];
  for (const s of steps) {
    const ts = parseUspsDate(s.date);
    const description = clean(s.detail) || clean(s.status);
    if (!ts) continue;
    events.push({ timestamp: ts, status: mapText(description), description, location: clean(s.location) || undefined });
  }
  if (!events.length) return { error: "unreadable" };
  // Newest first, as the page lists them; sort anyway in case of a layout change.
  events.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  const first = steps[0]!;
  const headline = clean(first.status);
  // The page's own headline ("Delivered", "USPS Awaiting Item") beats a guess from the scan text.
  const status = headline ? mapText(headline) : events[0]!.status;
  const delivered = status === "delivered";
  return {
    result: {
      carrier: "usps",
      trackingNumber,
      status,
      statusText: events[0]!.description,
      etaDate: delivered ? undefined : parseUspsEta(page.eta) ?? undefined,
      deliveredAt: delivered ? (events.find((e) => e.status === "delivered") ?? events[0])!.timestamp : undefined,
      lastLocation: events.find((e) => e.location)?.location,
      events,
      url: uspsTrackUrl(trackingNumber),
      raw: { source: "web" },
    },
  };
}

export function readWebPage(carrier: CarrierId, trackingNumber: string, page: WebPage, now = new Date()) {
  if (carrier === "ups") return readUpsPage(trackingNumber, page, now);
  if (carrier === "fedex") return readFedexPage(trackingNumber, page);
  return readUspsPage(trackingNumber, page);
}

/**
 * ups.com puts its milestone in front of the scan: "Out for Delivery, Out For Delivery Today",
 * "On the Way, Loaded on Delivery Vehicle". The scan alone is what the API says and reads better.
 */
export function tidyScan(text: string): string {
  const m = /^(on the way|out for delivery|delivered|label created|shipped|we have your package|in transit|preparing for delivery|delivery attempted|returned|exception)\s*,\s*(.+)$/i.exec(text.trim());
  if (!m) return text;
  const [, milestone, rest] = m as unknown as [string, string, string];
  // Off when the scan repeats it, or it only says the box is moving; "Delivered, Front Door" keeps it.
  const generic = /^(on the way|in transit)$/i.test(milestone);
  return generic || rest.toLowerCase().includes(milestone.toLowerCase()) ? rest.trim() : text;
}

// MARK: UPS and FedEx

/** "12/01/2026 6:29 P.M." or "Monday, 11/30/26 1:36 PM" → local time with no offset. */
export function parseSlashDate(s: string | null | undefined): string | null {
  const m = /(\d{1,2})\/(\d{1,2})\/(\d{2,4})(?:[^\d]+(\d{1,2}):(\d{2})\s*([ap])\.?\s*m\.?)?/i.exec(clean(s));
  if (!m) return null;
  const y = m[3]!.length === 2 ? `20${m[3]}` : m[3]!;
  let h = 0;
  if (m[4]) {
    h = Number(m[4]) % 12;
    if (m[6]!.toLowerCase() === "p") h += 12;
  }
  return `${y}-${m[1]!.padStart(2, "0")}-${m[2]!.padStart(2, "0")}T${String(h).padStart(2, "0")}:${m[5] ?? "00"}:00`;
}

/** "2:15 P.M. - 5:15 P.M." or "11:20am-3:20pm" → "14:15–17:15". */
export function parseWindow(s: string | null | undefined): string | null {
  const re = /(\d{1,2}):(\d{2})\s*([ap])\.?\s*m\.?/gi;
  const times = [...clean(s).matchAll(re)].map((m) => {
    let h = Number(m[1]) % 12;
    if (m[3]!.toLowerCase() === "p") h += 12;
    return `${String(h).padStart(2, "0")}:${m[2]}`;
  });
  return times.length >= 2 ? `${times[0]}–${times[1]}` : null;
}

/** A month and day with no year ("December 03"): the nearest such date, looking a little back and mostly ahead. */
function monthDay(mo: string, day: string, now: Date): string | null {
  const m = month(mo);
  if (!m) return null;
  const y = now.getUTCFullYear();
  const pick = [y - 1, y, y + 1]
    .map((yy) => `${yy}-${m}-${day.padStart(2, "0")}`)
    .find((d) => Date.parse(d + "T12:00:00Z") >= now.getTime() - 60 * 86400_000);
  return pick ?? null;
}

const UPS_NOT_FOUND = /could not locate|unable to find|not (been )?found|we don'?t have (any )?information|check the number/i;

function upsStatus(text: string): ShipmentStatus {
  const t = text.toLowerCase();
  if (!t) return "unknown";
  if (saysDelivered(t)) return "delivered";
  if (saysDeliveryFailed(t)) return "exception";
  if (t.includes("out for delivery") || t.includes("loaded on delivery vehicle")) return "out_for_delivery";
  if (t.includes("label created") || t.includes("shipper created a label") || t.includes("label has been created")) return "label_created";
  if (/exception|delay|attempt|return(ed|ing) to|refused|damaged|incorrect address|held/.test(t)) return "exception";
  return "in_transit";
}

function fedexStatus(text: string): ShipmentStatus {
  const t = text.toLowerCase();
  if (!t) return "unknown";
  if (saysDelivered(t)) return "delivered";
  if (saysDeliveryFailed(t)) return "exception";
  if (t.includes("out for delivery") || t.includes("on fedex vehicle for delivery")) return "out_for_delivery";
  if (t.includes("shipment information sent") || t.includes("label created")) return "label_created";
  if (/exception|delay|attempt|return(ed|ing) to|refused|damaged|incorrect address|clearance/.test(t)) return "exception";
  return "in_transit";
}

function build(
  carrier: CarrierId,
  trackingNumber: string,
  page: WebPage,
  parseDate: (s: string | null | undefined) => string | null,
  map: (s: string) => ShipmentStatus,
  notFound: RegExp,
): { events: TrackingEvent[] } | { error: WebReadError } {
  const steps = (page.steps ?? []).filter((s) => clean(s.detail) || clean(s.status));
  if (!steps.length) {
    const text = clean(page.text).slice(0, 5000);
    if (CHALLENGE.test(text) || CHALLENGE.test(clean(page.title))) return { error: "challenge" };
    if (notFound.test(text)) return { error: "not_found" };
    return { error: "unreadable" };
  }
  const events: TrackingEvent[] = [];
  for (const s of steps) {
    const ts = parseDate(s.date);
    const scan = clean(s.detail) || clean(s.status);
    if (!ts) continue;
    // A milestone label ("Out for Delivery") can say more than the scan text ("Out For Delivery Today").
    const status = map(scan) === "in_transit" && clean(s.status) ? map(clean(s.status)) : map(scan);
    events.push({ timestamp: ts, status, description: tidyScan(scan), location: clean(s.location) || undefined });
  }
  if (!events.length) return { error: "unreadable" };
  events.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  return { events };
}

export function readUpsPage(trackingNumber: string, page: WebPage, now = new Date()): { result: TrackingResult } | { error: WebReadError } {
  const b = build("ups", trackingNumber, page, parseSlashDate, upsStatus, UPS_NOT_FOUND);
  if ("error" in b) return b;
  const { events } = b;
  const headline = clean(page.headline).replace(/check_circle|help|info/gi, "").trim();
  const status = headline ? upsStatus(headline) : events[0]!.status;
  const delivered = status === "delivered";
  // "Tomorrow, December 03 , 2:15 P.M. - 5:15 P.M." / "Wednesday, December 03 by End of Day"
  const eta = clean(page.eta);
  const md = /([A-Za-z]+)\s+(\d{1,2})\b/.exec(eta.replace(/^(estimated delivery|scheduled delivery)\s*/i, "").replace(/^[A-Za-z]+day,\s*|^(today|tomorrow),\s*/i, ""));
  const etaDate = !delivered && md ? monthDay(md[1]!, md[2]!, now) : null;
  return {
    result: {
      carrier: "ups",
      trackingNumber,
      status,
      statusText: events[0]!.description,
      etaDate: etaDate ?? undefined,
      etaWindow: !delivered ? parseWindow(eta) ?? undefined : undefined,
      deliveredAt: delivered ? (events.find((e) => e.status === "delivered") ?? events[0])!.timestamp : undefined,
      lastLocation: events.find((e) => e.location)?.location,
      events,
      url: `https://www.ups.com/track?tracknum=${encodeURIComponent(trackingNumber)}`,
      raw: { source: "web" },
    },
  };
}

const FEDEX_NOT_FOUND = /unable to retrieve|not found|cannot locate|no record|tracking number (is )?(invalid|not)/i;

export function readFedexPage(trackingNumber: string, page: WebPage): { result: TrackingResult } | { error: WebReadError } {
  const b = build("fedex", trackingNumber, page, parseSlashDate, fedexStatus, FEDEX_NOT_FOUND);
  if ("error" in b) return b;
  const { events } = b;
  const overview = clean(page.eta);
  const deliveredLine = /DELIVERED\s+(\d{1,2}\/\d{1,2}\/\d{2,4}(?:\s+at\s+\d{1,2}:\d{2}\s*[ap]m)?)/i.exec(overview);
  const status = deliveredLine ? "delivered" : events[0]!.status;
  const delivered = status === "delivered";
  const est = /ESTIMATED DELIVERY(?: DATE)?\s+(\d{1,2}\/\d{1,2}\/\d{2,4})/i.exec(overview);
  const between = /ESTIMATED BETWEEN\s+([^A-Z]*?(?:am|pm)\s*-\s*[^A-Z]*?(?:am|pm))/i.exec(overview);
  return {
    result: {
      carrier: "fedex",
      trackingNumber,
      status,
      statusText: events[0]!.description,
      etaDate: !delivered && est ? parseSlashDate(est[1])?.slice(0, 10) : undefined,
      etaWindow: !delivered && between ? parseWindow(between[1]) ?? undefined : undefined,
      deliveredAt: delivered
        ? (deliveredLine && parseSlashDate(deliveredLine[1]!.replace(/\s+at\s+/i, " "))) || (events.find((e) => e.status === "delivered") ?? events[0])!.timestamp
        : undefined,
      lastLocation: events.find((e) => e.location)?.location,
      events,
      url: `https://www.fedex.com/fedextrack/?trknbr=${encodeURIComponent(trackingNumber)}`,
      raw: { source: "web" },
    },
  };
}

/** Validates what the app sent, keeping only strings of sane size. */
export function parseWebPage(body: unknown): WebPage | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : null);
  const steps = Array.isArray(b.steps)
    ? b.steps.slice(0, 200).map((x) => {
        const s = (x ?? {}) as Record<string, unknown>;
        return { status: str(s.status, 200), detail: str(s.detail, 300), location: str(s.location, 200), date: str(s.date, 100) };
      })
    : [];
  return { url: str(b.url, 500), title: str(b.title, 300), steps, eta: str(b.eta, 1000), headline: str(b.headline, 200), summary: str(b.summary, 1000), text: str(b.text, 5000) };
}
