// Carrier tracking pages, read by the native apps when the carrier's API isn't available to us
// (USPS only tracks labels from your own Mailer ID for free). The app's page script sends the
// page's raw strings; everything that interprets them lives here, so a wording change on the
// carrier's side is a server deploy, not an app update. Pure, so the Node tests can run it.
import { mapText, uspsTrackUrl } from "./usps.ts";
import type { CarrierId, TrackingEvent, TrackingResult } from "./types.ts";

/** Carriers the apps can check on the carrier's own website. */
export const WEB_CARRIERS: CarrierId[] = ["usps"];

export function webTrackUrl(carrier: CarrierId, n: string): string | null {
  return carrier === "usps" ? uspsTrackUrl(n) : null;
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
  eta?: string | null;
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

export function readWebPage(carrier: CarrierId, trackingNumber: string, page: WebPage) {
  if (carrier === "usps") return readUspsPage(trackingNumber, page);
  return { error: "unreadable" as const };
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
  return { url: str(b.url, 500), title: str(b.title, 300), steps, eta: str(b.eta, 200), summary: str(b.summary, 1000), text: str(b.text, 5000) };
}
