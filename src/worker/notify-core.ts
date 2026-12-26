// What changed, who wants to hear about it, and what the notification says. Pure, so the
// Node tests can import it; notify.ts does the database and relay parts.
import type { ShipmentStatus } from "../carriers/types.ts";

/** "service": tracking itself needs attention (a key turned down, out of credits, the apps gone quiet). Not a choice in the apps. */
export type NotifyKind = "shipped" | "outForDelivery" | "pickup" | "delivered" | "problem" | "dateChanged" | "newPackage" | "amazon" | "service";
export const NOTIFY_KINDS: NotifyKind[] = ["shipped", "outForDelivery", "pickup", "delivered", "problem", "dateChanged", "newPackage", "amazon"];

/** The app's choices, as it sends them. */
export interface DevicePrefs {
  events: NotifyKind[];
  /** The choices the app offers. Older builds don't send it (or don't know "pickup"): pickup follows delivered. */
  known: NotifyKind[] | null;
  outgoing: boolean;
  combine: boolean;
  /** Minutes after midnight in `timeZone`; null when quiet hours are off. */
  quiet: { start: number; end: number } | null;
  timeZone: string;
}

export interface NotifyEvent {
  kind: NotifyKind;
  shipmentId?: string;
  title: string;
  outbound?: boolean;
  statusText?: string | null;
  eta?: string | null;
  etaWindow?: string | null;
  prevEta?: string | null;
  merchant?: string | null;
  /** For amazon: signed_out or challenge. */
  detail?: string;
}

export interface Message {
  title: string;
  body: string;
  threadId: string;
  collapseId?: string;
  /** Which buttons the app shows: "delivered" (Archive) or "package" (Open). */
  category?: "delivered" | "package";
  data?: Record<string, string>;
}

/** The parts of a shipment the detector reads. */
export interface ShipmentLike {
  id: string;
  title: string;
  status: ShipmentStatus;
  eta_date: string | null;
  eta_window: string | null;
  status_text: string | null;
  direction: string;
  merchant: string | null;
  created_via: string;
  archived_at: string | null;
}

export interface Seen {
  status: string | null;
  eta_date: string | null;
}

/**
 * The notification a change deserves, if any. `prev` is undefined for a package Inbound
 * hasn't notified about before.
 */
export function detect(s: ShipmentLike, prev: Seen | undefined): NotifyEvent | null {
  if (s.archived_at) return null;
  const base = {
    shipmentId: s.id,
    title: s.title,
    outbound: s.direction === "outbound",
    statusText: s.status_text,
    eta: s.eta_date,
    etaWindow: s.eta_window,
    merchant: s.merchant,
  };
  // Only packages found in email are news; ones you add yourself aren't.
  if (!prev) return s.created_via === "email" ? { kind: "newPackage", ...base } : null;
  if (s.status !== prev.status) {
    if (s.status === "out_for_delivery") return { kind: "outForDelivery", ...base };
    // Waiting at a pickup point, whether the setting counts that as delivered or not.
    const atPickup = s.status === "ready_for_pickup" || (s.status === "delivered" && s.status_text === "Ready for pickup");
    if (atPickup) return prev.status === "delivered" || prev.status === "ready_for_pickup" ? null : { kind: "pickup", ...base };
    if (s.status === "delivered") return { kind: "delivered", ...base };
    if (s.status === "exception") return { kind: "problem", ...base };
    if (s.status === "in_transit" && (prev.status === "label_created" || prev.status === "unknown")) return { kind: "shipped", ...base };
  }
  const moving = s.status !== "delivered" && s.status !== "out_for_delivery" && s.status !== "ready_for_pickup";
  if (moving && prev.eta_date && s.eta_date && prev.eta_date !== s.eta_date) return { kind: "dateChanged", ...base, prevEta: prev.eta_date };
  return null;
}

/** An Amazon session that just started needing you. */
export function detectAmazon(value: string, prev: string | null | undefined): NotifyEvent | null {
  if ((value === "signed_out" || value === "challenge") && value !== prev) return { kind: "amazon", title: "Amazon needs you", detail: value };
  return null;
}

/**
 * Tracking problems go to every device that has notifications on at all: they're rare, and
 * they're the only way you'd find out tracking stopped.
 */
export function wants(p: DevicePrefs, e: NotifyEvent): boolean {
  if (e.kind === "service") return p.events.length > 0;
  const kind = e.kind === "pickup" && !p.known?.includes("pickup") ? "delivered" : e.kind;
  return p.events.includes(kind) && (!e.outbound || p.outgoing);
}

const CARRIER_NAMES: Record<string, string> = { ups: "UPS", fedex: "FedEx", usps: "USPS" };

/**
 * The notification a change in tracking health deserves, if any. Keys are client_state keys:
 * "key:<carrier>" (rejected | ok), "17track" (out_of_credits | ok), "apps" (stale | ok; detail
 * is how many packages).
 */
export function detectService(key: string, value: string, detail: string | null, prev: string | null | undefined): NotifyEvent | null {
  if (value === prev) return null;
  if (key.startsWith("key:") && value === "rejected") {
    const name = CARRIER_NAMES[key.slice(4)] ?? key.slice(4).toUpperCase();
    return { kind: "service", title: `${name} tracking stopped`, detail: `${name} turned down the key in Settings. Inbound will use 17TRACK or the Inbound app for now.` };
  }
  if (key === "17track" && value === "out_of_credits")
    return { kind: "service", title: "17TRACK is out of free credits", detail: "The Inbound app will read carrier websites until 17TRACK has credits again." };
  if (key === "apps" && value === "stale") {
    const n = Number(detail) || 0;
    return {
      kind: "service",
      title: n === 1 ? "A package isn't updating" : "Packages aren't updating",
      detail: `${n === 1 ? "One package hasn't" : `${n || "Some"} packages haven't`} been checked in 12 hours. Open Inbound on your iPhone or Mac to update ${n === 1 ? "it" : "them"}.`,
    };
  }
  return null;
}

/** Minutes after midnight, now, in a time zone. */
export function minutesNow(timeZone: string, now = new Date()): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(now);
  const n = (t: string) => Number(parts.find((x) => x.type === t)?.value ?? 0);
  return n("hour") * 60 + n("minute");
}

export function inQuietHours(p: DevicePrefs, now = new Date()): boolean {
  if (!p.quiet || p.quiet.start === p.quiet.end) return false;
  const m = minutesNow(safeZone(p.timeZone), now);
  const { start, end } = p.quiet;
  // 22:00 → 07:00 wraps past midnight.
  return start < end ? m >= start && m < end : m >= start || m < end;
}

export function safeZone(tz: string): string {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return "UTC";
  }
}

/** "today", "tomorrow", or a weekday / date for an ETA (YYYY-MM-DD). */
export function dayName(eta: string, timeZone: string, now = new Date()): string {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: safeZone(timeZone) }).format(now); // YYYY-MM-DD
  const days = Math.round((Date.parse(eta + "T12:00:00Z") - Date.parse(today + "T12:00:00Z")) / 86400_000);
  const d = new Date(eta + "T12:00:00Z");
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days > 1 && days < 7) return d.toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
}

/**
 * A delivery window, short: "12:00–16:00" or "12:00 PM – 4:00 PM" → "12–4pm", "9:30–13:00" → "9:30am–1pm".
 * Anything it can't read comes back as it was. ui.ts and the apps' Fmt.window do the same.
 */
export function windowText(w: string | null | undefined): string {
  const raw = String(w ?? "").trim();
  const parts = raw.split(/\s*[–—-]\s*/);
  if (parts.length !== 2) return raw;
  const parse = (t: string) => {
    const m = /^(\d{1,2})(?::(\d{2}))?\s*(?:([ap])\.?m\.?)?$/i.exec(t);
    return m ? { h: Number(m[1]), m: Number(m[2] ?? 0), colon: m[2] !== undefined, ap: m[3]?.toLowerCase() } : null;
  };
  const a = parse(parts[0]!), b = parse(parts[1]!);
  if (!a || !b || a.m > 59 || b.m > 59) return raw;
  const mins = (t: { h: number; m: number }, ap?: string) => (ap ? (t.h % 12) + (ap === "p" ? 12 : 0) : t.h) * 60 + t.m;
  let start: number, end: number;
  if (!a.ap && !b.ap) {
    // 24-hour clock: only when written with minutes ("12:00–16:00"), not "12-4".
    if (!a.colon || !b.colon || a.h > 23 || b.h > 23) return raw;
    start = mins(a);
    end = mins(b);
  } else {
    if (a.h > 12 || b.h > 12 || a.h === 0 || b.h === 0) return raw;
    end = mins(b, b.ap ?? a.ap);
    start = mins(a, a.ap ?? b.ap);
    // "11–2pm" means 11am.
    if (!a.ap && start > end) start = mins(a, b.ap === "p" ? "a" : "p");
  }
  const half = (n: number) => (n < 720 ? "am" : "pm");
  const clock = (n: number) => {
    const h = Math.floor(n / 60), m = n % 60;
    return String(h % 12 || 12) + (m ? ":" + String(m).padStart(2, "0") : "");
  };
  return clock(start) + (half(start) === half(end) ? "" : half(start)) + "–" + clock(end) + half(end);
}

function line(e: NotifyEvent, tz: string, now: Date): string {
  switch (e.kind) {
    case "shipped":
      return e.eta ? `Shipped · arriving ${dayName(e.eta, tz, now)}` : "Shipped";
    case "outForDelivery":
      return e.etaWindow ? `Out for delivery · ${windowText(e.etaWindow)}` : "Out for delivery";
    case "pickup":
      return "Ready for pickup";
    case "delivered":
      return "Delivered";
    case "problem":
      return e.statusText || "Delivery problem";
    case "dateChanged":
      return `Now arriving ${dayName(e.eta!, tz, now)}` + (e.prevEta ? ` (was ${dayName(e.prevEta, tz, now)})` : "");
    case "newPackage":
      return e.merchant ? `New package from ${e.merchant}` : "New package added";
    case "amazon":
      return e.detail === "challenge"
        ? "Amazon showed a robot check. Sign in again in Inbound's Settings."
        : "Amazon signed you out. Sign in again in Inbound's Settings.";
    case "service":
      return e.detail ?? "";
  }
}

const GROUP_TITLE: Record<NotifyKind, (n: number) => string> = {
  shipped: (n) => `${n} packages shipped`,
  outForDelivery: (n) => `${n} packages out for delivery`,
  pickup: (n) => `${n} packages ready for pickup`,
  delivered: (n) => `${n} packages delivered`,
  problem: (n) => `${n} delivery problems`,
  dateChanged: (n) => `${n} delivery dates changed`,
  newPackage: (n) => `${n} new packages`,
  amazon: () => "Amazon needs you",
  service: () => "Tracking needs attention",
};

const SHORT: Record<NotifyKind, string> = {
  shipped: "Shipped",
  outForDelivery: "Out for delivery",
  pickup: "Ready for pickup",
  delivered: "Delivered",
  problem: "Problem",
  dateChanged: "New date",
  newPackage: "Added",
  amazon: "Amazon",
  service: "Tracking",
};

function single(e: NotifyEvent, tz: string, now: Date): Message {
  return {
    title: e.title,
    body: line(e, tz, now),
    threadId: e.shipmentId ?? e.kind,
    // A newer notification about the same package replaces the older one.
    collapseId: e.shipmentId ? `s-${e.shipmentId}`.slice(0, 64) : e.kind === "service" ? `svc-${e.title}`.slice(0, 64) : e.kind,
    // Waiting at a pickup point gets Open, not Archive: someone still has to go get it.
    category: e.shipmentId ? (e.kind === "delivered" ? "delivered" : "package") : undefined,
    data: e.shipmentId ? { shipmentId: e.shipmentId } : undefined,
  };
}

/**
 * Turns one device's events into notifications. Delivery problems and Amazon sign-in go out on their own;
 * with `combine`, everything else that happened together becomes one summary.
 */
export function compose(events: NotifyEvent[], p: DevicePrefs, now = new Date()): Message[] {
  return composeWithEvents(events, p, now).map((x) => x.message);
}

/** The same, with the events each notification tells of, so one that couldn't be sent can wait. */
export function composeWithEvents(events: NotifyEvent[], p: DevicePrefs, now = new Date()): { message: Message; events: NotifyEvent[] }[] {
  // A package that changed twice while you weren't listening: only its latest news matters.
  const latest = new Map<string, NotifyEvent>();
  for (const e of events) latest.set(e.shipmentId ?? (e.kind === "service" ? e.title : e.kind), e);
  const list = [...latest.values()];
  const tz = p.timeZone;
  const alone = list.filter((e) => e.kind === "problem" || e.kind === "amazon" || e.kind === "service" || !p.combine);
  const rest = list.filter((e) => !alone.includes(e));
  const out = alone.map((e) => ({ message: single(e, tz, now), events: [e] }));
  if (rest.length === 1) out.push({ message: single(rest[0]!, tz, now), events: rest });
  else if (rest.length > 1) {
    const kinds = new Set(rest.map((e) => e.kind));
    const sameKind = kinds.size === 1;
    const message: Message = {
      title: sameKind ? GROUP_TITLE[rest[0]!.kind](rest.length) : `${rest.length} package updates`,
      body: sameKind ? rest.map((e) => e.title).join(", ") : rest.map((e) => `${SHORT[e.kind]}: ${e.title}`).join("\n"),
      threadId: "inbound",
    };
    out.push({ message, events: rest });
  }
  return out;
}

/** Checks and tidies what the app sent. */
export function parsePrefs(raw: unknown): DevicePrefs | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const kinds = (v: unknown) => (Array.isArray(v) ? v.filter((e): e is NotifyKind => NOTIFY_KINDS.includes(e as NotifyKind)) : []);
  const events = kinds(r.events);
  const q = r.quiet as Record<string, unknown> | null | undefined;
  const mins = (v: unknown) => (typeof v === "number" && v >= 0 && v < 1440 ? Math.floor(v) : null);
  const start = q ? mins(q.start) : null;
  const end = q ? mins(q.end) : null;
  return {
    events,
    known: Array.isArray(r.known) ? kinds(r.known) : null,
    outgoing: r.outgoing === true,
    combine: r.combine !== false,
    quiet: start !== null && end !== null ? { start, end } : null,
    timeZone: typeof r.timeZone === "string" ? safeZone(r.timeZone) : "UTC",
  };
}
