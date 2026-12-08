// What the apps' page reader sends for one page, and how the server reads it: carrier pages become
// the same WebPage the older apps send (src/carriers/web-read.ts reads those), and Amazon pages
// become the same update the older apps parsed on the device (src/worker/client-update.ts).
// Pure, so the Node tests run it.
import type { WebPage } from "../carriers/web-read.ts";
import { localDay, eventMs } from "../worker/db.ts";

/** One page, as the reader found it. Every value is a raw string from the page. */
export interface PageRead {
  profile: string;
  version: number;
  url: string;
  title: string | null;
  fields: Record<string, string | null>;
  rows: Record<string, string | null>[];
  items: { name: string; asin: string | null; image: string | null }[];
  links: Record<string, string | null>;
  /** A sign-in page or robot check the reader recognized from the profile's `walls`. */
  wall: "signed_out" | "challenge" | "not_found" | null;
  /** Some of the page's visible text, only when the profile asks for it and no rows were found. */
  text: string | null;
}

const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.slice(0, max) : null);

function strMap(v: unknown, maxKeys: number, maxLen: number): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const [k, x] of Object.entries(v).slice(0, maxKeys)) if (/^[A-Za-z][\w-]{0,40}$/.test(k)) out[k] = str(x, maxLen);
  return out;
}

/** Validates one read, keeping only strings of sane size. Null when it isn't a read at all. */
export function parsePageRead(body: unknown): PageRead | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  const profile = str(b.profile, 60);
  const url = str(b.url, 1000);
  if (!profile || !url) return null;
  const wall = b.wall === "signed_out" || b.wall === "challenge" || b.wall === "not_found" ? b.wall : null;
  return {
    profile,
    version: Number.isInteger(b.version) ? (b.version as number) : 0,
    url,
    title: str(b.title, 300),
    fields: strMap(b.fields, 30, 1500),
    rows: Array.isArray(b.rows) ? b.rows.slice(0, 200).map((r) => strMap(r, 20, 500)) : [],
    items: Array.isArray(b.items)
      ? b.items.slice(0, 50).flatMap((x) => {
          const i = (x ?? {}) as Record<string, unknown>;
          const name = str(i.name, 600);
          return name ? [{ name, asin: str(i.asin, 20), image: str(i.image, 1000) }] : [];
        })
      : [],
    links: strMap(b.links, 10, 1000),
    wall,
    text: str(b.text, 5000),
  };
}

/** The body of `POST /api/shipments/:id/page-read`: one read, or an order page and the box's page it led to. */
export function parsePageReads(body: unknown): PageRead[] | null {
  const b = body as Record<string, unknown> | null;
  const list = b && Array.isArray(b.reads) ? b.reads.slice(0, 3) : body ? [body] : [];
  const reads = list.map(parsePageRead);
  return reads.length && reads.every(Boolean) ? (reads as PageRead[]) : null;
}

// ---- Carrier pages ----

/** A carrier read, as the WebPage the older apps send: the same parsers read both. */
export function toWebPage(r: PageRead): WebPage {
  const f = r.fields;
  return {
    url: r.url,
    title: r.title,
    steps: r.rows.map((row) => ({
      status: row.status ?? null,
      detail: row.detail ?? row.message ?? null,
      location: row.location ?? null,
      // UPS gives the date and time apart; FedEx a day header and a time per scan.
      date: [row.day, row.date, row.time].filter(Boolean).join(" ") || null,
    })),
    eta: f.eta ?? null,
    headline: f.headline ?? null,
    summary: f.summary ?? null,
    text: r.text,
  };
}

// ---- Amazon: the rules the apps ran on the device before 0.6, moved here unchanged. ----

const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

export function amazonStatus(s: string): string | null {
  const t = s.toLowerCase();
  if (!t) return null;
  if (t.startsWith("delivered") || t.includes("was delivered")) return "delivered";
  if (t.includes("out for delivery")) return "out_for_delivery";
  if (t.includes("attempted") || t.includes("undeliverable") || t.includes("damaged") || t.includes("returning to sender")) return "exception";
  if (t.startsWith("ordered") || t.includes("not yet shipped") || t.includes("preparing for shipment")) return "label_created";
  if (["arriving", "expected", "shipped", "in transit", "running late", "delayed"].some((w) => t.includes(w))) return "in_transit";
  return null;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** "2026-12-01" plus `n` days. */
function addDays(ymd: string, n: number): string {
  const d = new Date(ymd + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 86400_000);

/**
 * The day a headline names, in the person's time zone: today, tomorrow, yesterday, a weekday, or
 * "December 3" / "Dec 3". Weekdays and month-days without a year go forward for ETAs and back for
 * deliveries. Returns "YYYY-MM-DD".
 */
export function amazonDay(s: string, now: Date, tz: string, preferPast: boolean): string | null {
  const t = s.toLowerCase();
  const today = localDay(now.getTime(), tz);
  if (/\btoday\b/.test(t)) return today;
  if (/\btomorrow\b/.test(t)) return addDays(today, 1);
  if (/\byesterday\b/.test(t)) return addDays(today, -1);

  const m = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?\b/.exec(t);
  if (m) {
    const mo = String(MONTHS.indexOf(m[1]!.slice(0, 3)) + 1).padStart(2, "0");
    const d = m[2]!.padStart(2, "0");
    if (m[3]) return `${m[3]}-${mo}-${d}`;
    const y = Number(today.slice(0, 4));
    const guess = `${y}-${mo}-${d}`;
    const days = daysBetween(today, guess);
    if (!preferPast && days < -60) return `${y + 1}-${mo}-${d}`;
    if (preferPast && days > 60) return `${y - 1}-${mo}-${d}`;
    return guess;
  }

  const todayIdx = new Date(today + "T12:00:00Z").getUTCDay();
  for (const [i, name] of WEEKDAYS.entries()) {
    if (!new RegExp(`\\b${name.slice(0, 3)}[a-z]*\\b`).test(t)) continue;
    let diff = (i - todayIdx + 7) % 7;
    if (preferPast) diff = diff === 0 ? 0 : diff - 7;
    return addDays(today, diff);
  }
  return null;
}

/** "11:00–15:00" from "between 11 AM and 3 PM", "11am - 3pm" or "7:30 AM – 11 AM". */
export function amazonWindow(s: string): string | null {
  const m = /(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?\s*(?:-|–|to|and)\s*(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?/.exec(s.toLowerCase());
  if (!m) return null;
  const hm = (h: string, mm: string | undefined, ap: string) => {
    let hour = Number(h);
    if (hour < 1 || hour > 12) return null;
    if (ap === "p" && hour !== 12) hour += 12;
    if (ap === "a" && hour === 12) hour = 0;
    return `${String(hour).padStart(2, "0")}:${(mm ?? "00").padStart(2, "0")}`;
  };
  const a = hm(m[1]!, m[2], m[3]!), b = hm(m[4]!, m[5], m[6]!);
  return a && b ? `${a}–${b}` : null;
}

/** A box Amazon handed to UPS, FedEx or USPS, from the "handoff" snippet. Amazon's own TBA numbers aren't carrier numbers. */
export function amazonHandoff(text: string): { carrier: string; number: string } | null {
  const m = /tracking (?:id|number)\s*:?\s*([A-Z0-9]{8,34})/i.exec(text);
  if (!m) return null;
  const number = m[1]!.toUpperCase();
  if (number.startsWith("TBA")) return null;
  const near = text.slice(Math.max(0, m.index - 200), m.index + m[0].length);
  const says = (w: string) => new RegExp(`\\b${w}\\b`, "i").test(near);
  const carrier = number.startsWith("1Z") ? "ups" : says("USPS") || says("Postal Service") ? "usps" : says("FedEx") ? "fedex" : says("UPS") ? "ups" : null;
  return carrier ? { carrier, number } : null;
}

/** Local "YYYY-MM-DD" and "1:42 PM" in `tz` → UTC ISO. */
function localToIso(ymd: string, time: string | null, tz: string): string {
  let h = 0, mm = 0;
  const m = time ? /(\d{1,2}):(\d{2})\s*([ap])\.?m/.exec(time.toLowerCase()) : null;
  if (m) {
    h = Number(m[1]) % 12 + (m[3] === "p" ? 12 : 0);
    mm = Number(m[2]);
  }
  const local = `${ymd}T${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00`;
  return new Date(eventMs(local, tz)).toISOString().replace(".000Z", "Z");
}

function amazonTrackUrl(url: string): string | null {
  try {
    const u = new URL(url);
    if (!u.pathname.includes("/progress-tracker/package")) return null;
    const order = u.searchParams.get("orderId"), ship = u.searchParams.get("shipmentId");
    if (!order || !ship) return null;
    return `https://www.amazon.com/progress-tracker/package?orderId=${order}&shipmentId=${ship}&packageIndex=${u.searchParams.get("packageIndex") ?? "0"}`;
  } catch {
    return null;
  }
}

const IMAGE_HOSTS = ["m.media-amazon.com", "images-na.ssl-images-amazon.com"];

/**
 * Amazon reads → the body `parseClientUpdate` takes, the same one the older apps sent. With two
 * reads (an order page, then the box's own page), the order page's items win: it marks its own,
 * and the tracking page carries ads.
 */
export function amazonUpdate(reads: PageRead[], now: Date, tz: string): Record<string, unknown> {
  const wall = reads.find((r) => r.wall)?.wall;
  if (wall === "signed_out" || wall === "challenge") return { source: "amazon", error: wall };
  const last = reads.at(-1)!;
  const f = last.fields;
  const primary = clean(f.primary) || null;
  const statusLine = clean(f.statusLine) || null;
  const statusSource = primary ?? statusLine ?? "";
  const headline = [primary, clean(f.secondary)].filter(Boolean).join(" ");
  const u: Record<string, unknown> = { source: "amazon", events: [] };

  const status = amazonStatus(statusSource);
  if (status) u.status = status;
  if (primary ?? statusLine) u.status_text = primary ?? statusLine;

  const events = last.rows.flatMap((row) => {
    const message = clean(row.message);
    const day = row.day ? amazonDay(row.day, now, tz, true) : null;
    if (!message || !day) return [];
    const location = clean(row.location) || undefined;
    return [{ timestamp: localToIso(day, row.time ?? null, tz), status: amazonStatus(message) ?? undefined, description: message, location }];
  });
  u.events = events;

  if (status === "delivered") {
    const ev = events.find((e) => e.status === "delivered");
    const day = ev ? null : amazonDay(statusSource, now, tz, true);
    if (ev) u.delivered_at = ev.timestamp;
    else if (day) u.delivered_at = localToIso(day, "12:00 pm", tz);
  } else {
    const day = amazonDay(statusSource, now, tz, false);
    if (day) {
      u.eta_date = day;
      const w = amazonWindow(headline);
      if (w) u.eta_window = w;
    }
  }

  const handoff = reads.map((r) => r.fields.handoff).find(Boolean);
  const h = handoff ? amazonHandoff(handoff) : null;
  if (h) {
    u.carrier = h.carrier;
    u.tracking_number = h.number;
  }

  const source = reads.find((r) => r.items.length && r !== last && !r.url.includes("progress-tracker")) ?? last;
  const items = source.items.flatMap((i) => {
    const name = clean(i.name);
    if (name.length < 3 || ["buy it again", "view your item", "write a product review"].includes(name.toLowerCase())) return [];
    if (/^(sponsored|advertisement|ad\b)/i.test(name)) return [];
    let image: string | undefined;
    try { if (i.image && i.image.startsWith("https://") && IMAGE_HOSTS.includes(new URL(i.image).hostname)) image = i.image; } catch {}
    return [{ name: name.slice(0, 300), quantity: 1, asin: i.asin && /^[A-Z0-9]{10}$/.test(i.asin) ? i.asin : undefined, image_url: image }];
  });
  if (items.length) u.items = items.slice(0, 50);

  const track = reads.map((r) => amazonTrackUrl(r.url)).find(Boolean);
  if (track) u.track_url = track;
  return u;
}

/** True when an Amazon update says nothing: the page loaded but matched nothing the parser knows. */
export function amazonUpdateEmpty(u: Record<string, unknown>): boolean {
  return !u.error && !u.status && !u.eta_date && !(u.items as unknown[] | undefined)?.length && !(u.events as unknown[]).length && !u.tracking_number;
}
