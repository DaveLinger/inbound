// Rule-based email parser. Pure functions with no I/O, so they run in Node
// tests and in the Worker. The Claude fallback (llm.ts) refines its output.
import { passesChecksum, trackingNumberFor } from "../carriers/checksum.ts";
import { detectCarriers, normalizeTrackingNumber } from "../carriers/detect.ts";
import type { CarrierId, ShipmentStatus } from "../carriers/types.ts";
import { saysDeliveryFailed, withoutPendingDelivery } from "../carriers/wording.ts";

export interface InboundEmail {
  envelopeFrom: string;
  to: string;
  fromAddress: string;
  fromName: string;
  subject: string;
  text: string;
  html: string;
  receivedAt: Date;
  /** The Message-ID header, without angle brackets; spots the same email arriving twice. */
  messageId?: string;
}

export type Direction = "inbound" | "outbound";
export type Category = "return" | "sale" | "gift" | "warranty" | "personal" | "other";
export type Confidence = "high" | "medium" | "low";

export interface ParsedShipment {
  trackingNumber?: string;
  carrier?: CarrierId;
  /** A carrier Inbound can't track, by name ("DHL"); `carrier` is unset then. */
  carrierName?: string;
  title?: string;
  merchant?: string;
  orderNumber?: string;
  direction: Direction;
  category?: Category;
  status?: ShipmentStatus;
  statusText?: string;
  etaDate?: string;
  /** Amazon's own tracking page for this shipment (see amazonTrackUrl). */
  trackUrl?: string;
  confidence: Confidence;
}

export type EmailKind = "gmail_verification" | "carrier_notice" | "merchant" | "unrelated";

export interface ParseResult {
  kind: EmailKind;
  parser: string;
  verification?: { code?: string; link?: string; forwarder?: string };
  shipments: ParsedShipment[];
  /** The rules fully understood this email; don't send it to Claude. */
  final?: boolean;
}

export interface ParseOptions {
  /** The user's name, e.g. "Dave Linger". Lets the parser spot packages going to someone else. */
  ownerName?: string;
  /** The user's time zone: which day "today" is in an email that arrives in the evening. */
  timeZone?: string;
}

// ---------------------------------------------------------------------------
// Text helpers

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d|td)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

export function bodyText(email: InboundEmail): string {
  const t = email.text?.trim();
  return t && t.length > 40 ? t : htmlToText(email.html ?? "");
}

function extractLinks(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)) {
    let url = m[1]!.replace(/&amp;/g, "&");
    // Unwrap click-tracking redirects that URL-encode the real link.
    for (let i = 0; i < 3; i++) {
      try {
        const decoded = decodeURIComponent(url);
        if (decoded === url) break;
        url = decoded;
      } catch {
        break;
      }
    }
    out.push(url);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Tracking numbers

const URL_PARAM_PATTERNS: Array<[RegExp, CarrierId | undefined]> = [
  [/ups\.com\/.*?(?:tracknum|trackingNumber|InquiryNumber1)=([0-9A-Z]{10,})/i, "ups"],
  [/fedex\.com\/.*?(?:trknbr|tracknumbers|trackingnumber)=([0-9]{10,34})/i, "fedex"],
  [/usps\.com\/.*?(?:tLabels|qtc_tLabels1|trackingNumber)=([0-9A-Z]{10,34})/i, "usps"],
  [/(?:tracking[_-]?(?:numbers?|num|id)?|trackNum)=([0-9A-Z]{10,34})/i, undefined],
];

export interface TrackingCandidate {
  number: string;
  carrier: CarrierId;
  /** Found in a carrier tracking link or right after a "tracking" label. */
  strong: boolean;
}

export function findTrackingNumbers(text: string, html: string): TrackingCandidate[] {
  const found = new Map<string, TrackingCandidate>();
  const add = (raw: string, strong: boolean, hint?: CarrierId) => {
    let n = normalizeTrackingNumber(raw);
    const carriers = hint ? [hint, ...detectCarriers(n).filter((c) => c !== hint)] : detectCarriers(n);
    const valid = carriers.find((c) => passesChecksum(c, n));
    // Without a valid check digit, only accept numbers from a carrier's own link.
    const carrier = valid ?? (strong && hint ? hint : undefined);
    if (!carrier) return;
    // Track the number a label barcode carries, not the barcode (USPS "420" + ZIP, FedEx "96…").
    n = trackingNumberFor(carrier, n);
    const prev = found.get(n);
    if (!prev || (strong && !prev.strong)) found.set(n, { number: n, carrier, strong });
  };

  // Links count only through the carrier/tracking patterns below. Any other number inside a URL
  // (a help-article id, a campaign id) isn't a tracking number, so URLs are cut out of the text.
  const textLinks = text.match(/https?:\/\/[^\s<>"]+/gi) ?? [];
  text = text.replace(/<?https?:\/\/[^\s<>"]+>?/gi, " ");

  for (const url of [...extractLinks(html), ...textLinks]) {
    for (const [re, hint] of URL_PARAM_PATTERNS) {
      const m = re.exec(url);
      if (m) {
        // Some links carry several numbers separated by commas.
        for (const part of m[1]!.split(/[,%]/)) add(part, true, hint);
        break;
      }
    }
  }

  const labelled = /tracking\s*(?:#|no\.?|number|id)?\s*[:#]?\s*([0-9A-Z][0-9A-Z \-]{9,40})/gi;
  for (const m of text.matchAll(labelled)) add(m[1]!.replace(/\s+[A-Za-z].*$/, ""), true);

  // Lookarounds keep prices like "27.549999999999997" from matching.
  const tokens = /(?<![.,$\d])\b(1Z[0-9A-Z]{16}|[A-Z]{2}\d{9}US|\d{12}|\d{15}|\d{20,22}|\d{26}|\d{30}|\d{34})\b(?![.,]\d)/g;
  // A bare number right under another field's label (FedEx lists "Reference", "Department number",
  // "Purchase order number") is that field, even when it happens to pass a check digit.
  const otherField = /(?:reference|ref\.?|department|dept\.?|purchase order|p\.?o\.?|invoice|account|customer|order|phone|confirmation)\s*(?:#|no\.?|number|id)?\s*:?\s*$/i;
  for (const m of text.matchAll(tokens)) {
    if (otherField.test(text.slice(Math.max(0, m.index! - 40), m.index!))) continue;
    add(m[1]!, false);
  }
  // Grouped digits like "9200 9699 7000 1793 1587 19".
  for (const m of text.matchAll(/\b(\d{4}(?: \d{4}){4,5}(?: \d{1,4})?)\b/g)) add(m[1]!, false);

  return [...found.values()];
}

// ---------------------------------------------------------------------------
// Status and dates

export function statusFromText(raw: string): { status?: ShipmentStatus; text?: string } {
  // Progress bars ("Ordered Shipped Out for delivery Delivered") list every stage.
  const plain = raw.replace(/ordered\s+shipped\s+out for delivery\s+delivered/gi, " ");
  const s = withoutPendingDelivery(plain);
  const rules: Array<[RegExp, ShipmentStatus, string]> = [
    [/\bwas delivered\b|\bdelivered\b(?!\s+(?:by|on|today by|tomorrow))|has been delivered/i, "delivered", "Delivered"],
    [/out for delivery/i, "out_for_delivery", "Out for delivery"],
    [/delay|exception|delivery attempt|unable to deliver|action required|held at|returned to sender/i, "exception", "Delivery exception"],
    [/label (?:created|purchased)|shipment information (?:sent|received)|pre-shipment|ready to ship/i, "label_created", "Label created"],
    [/scheduled for delivery|on (?:the|its) way|in transit|has shipped|have shipped|shipped|arriving|expected delivery|is coming/i, "in_transit", "In transit"],
  ];
  for (const [re, status, text] of rules) {
    if (re.test(s)) return { status, text };
    if (status === "delivered" && saysDeliveryFailed(plain)) return { status: "exception", text: "Delivery exception" };
  }
  return {};
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

function ymd(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Noon UTC on the calendar day it is in `tz` at `d`, so day arithmetic and ymd() give the user's days. */
function localNoon(d: Date, tz = "America/New_York"): Date {
  let day: string;
  try {
    day = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(d);
  } catch {
    day = ymd(d); // not a time zone we know
  }
  return new Date(`${day}T12:00:00Z`);
}

/** Picks the year that puts month/day nearest to (and not long before) `ref`. */
function withYear(month: number, day: number, ref: Date, year?: number): string | undefined {
  if (month < 0 || month > 11 || day < 1 || day > 31) return undefined;
  let y = year ?? ref.getUTCFullYear();
  if (year !== undefined && year < 100) y = 2000 + year;
  let d = new Date(Date.UTC(y, month, day));
  if (year === undefined && d.getTime() < ref.getTime() - 60 * 86400_000) {
    d = new Date(Date.UTC(y + 1, month, day));
  }
  return ymd(d);
}

export function parseLooseDate(s: string, ref: Date): string | undefined {
  const t = s.trim().toLowerCase();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(?:[a-z]+,?\s+)?(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/.exec(t);
  if (m) return withYear(Number(m[1]) - 1, Number(m[2]), ref, m[3] ? Number(m[3]) : undefined);
  m = /^(?:[a-z]+,?\s+)?([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?/.exec(t);
  if (m && MONTHS.includes(m[1]!)) {
    return withYear(MONTHS.indexOf(m[1]!), Number(m[2]), ref, m[3] ? Number(m[3]) : undefined);
  }
  if (/^today\b/.test(t)) return ymd(ref);
  if (/^tomorrow\b/.test(t)) return ymd(new Date(ref.getTime() + 86400_000));
  m = /^([a-z]{3})[a-z]*\b/.exec(t);
  if (m && WEEKDAYS.includes(m[1]!)) {
    const diff = (WEEKDAYS.indexOf(m[1]!) - ref.getUTCDay() + 7) % 7;
    return ymd(new Date(ref.getTime() + diff * 86400_000));
  }
  return undefined;
}

export function etaFromText(s: string, ref: Date): string | undefined {
  const re =
    /(?:scheduled|estimated|expected|anticipated|arriving|arrives|delivery date|deliver(?:y|ed)? by|delivery(?: is)? (?:on|by)|will arrive|now arriving)[^\n]{0,30}?[:\-]?\s*(?:on|by)?\s*((?:today|tomorrow)|(?:[A-Za-z]+,?\s+)?(?:\d{1,2}\/\d{1,2}(?:\/\d{2,4})?|[A-Za-z]{3,9}\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?)|(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*)/i;
  const m = re.exec(s);
  return m ? parseLooseDate(m[1]!, ref) : undefined;
}

// ---------------------------------------------------------------------------
// Classification

const CARRIER_SENDERS: Array<[RegExp, CarrierId]> = [
  [/@(?:[a-z0-9.-]+\.)?ups\.com$/i, "ups"],
  [/@(?:[a-z0-9.-]+\.)?fedex\.com$/i, "fedex"],
  [/@(?:[a-z0-9.-]+\.)?usps\.(?:com|gov)$/i, "usps"],
];

const MARKETPLACE = /ebay|etsy|mercari|poshmark|depop|facebook|offerup|whatnot|grailed/i;
const LABEL_SERVICE = /pirateship|pirate ship|click-n-ship|clicknship|shippo|easypost|stamps\.com|paypal shipping/i;

const OUTBOUND =
  /return label|your return|return (?:authorization|request|shipment)|\bRMA\b|drop(?:-| )?off|label (?:created|purchased|is ready)|print(?:ed)? (?:your|the) (?:shipping )?label|you(?:'ve| have) created a shipment|shipment from you|you sold|item sold|ship (?:it|your item) by/i;

function categorize(subject: string, body: string, from: string): { direction: Direction; category?: Category } {
  const s = `${subject}\n${body.slice(0, 3000)}`;
  // Label services also email buyers on a seller's behalf ("Your shipment is on its way!"):
  // those are inbound. Their receipts and label emails are the user's own shipments.
  const sellerNotice = /on (?:its|the) way|has shipped|will ship/i.test(subject);
  const outbound = OUTBOUND.test(s) || (LABEL_SERVICE.test(from) && !sellerNotice);
  if (!outbound) return { direction: "inbound" };
  if (/return|refund|\bRMA\b/i.test(s)) {
    return { direction: "outbound", category: /warranty|repair|\bRMA\b/i.test(s) ? "warranty" : "return" };
  }
  if (MARKETPLACE.test(from) || /you sold|item sold|ship (?:it|your item) by/i.test(s)) {
    return { direction: "outbound", category: "sale" };
  }
  return { direction: "outbound" };
}

function merchantFrom(email: InboundEmail): string | undefined {
  const name = email.fromName
    .replace(/["']/g, "")
    .replace(/\b(customer (?:service|care|support)|shipping|orders?|notifications?|no-?reply|team|updates?)\b/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (name) return name;
  const domain = /@([^.>]+)\./.exec(email.fromAddress)?.[1];
  return domain ? domain[0]!.toUpperCase() + domain.slice(1) : undefined;
}

function titleFromSubject(subject: string): string | undefined {
  const s = subject.replace(/^(?:fwd?|re):\s*/i, "").replace(/^[^\p{L}\p{N}"“'‘]+/u, "");
  const quoted = /["“'‘](.{3,80}?)["”'’]/.exec(s);
  if (quoted) return quoted[1]!.trim();
  const patterns = [
    /^shipped(?: \d+ items?)?:\s*(.+)$/i,
    /^(?:your )?(.{3,60}?) (?:has|have) (?:shipped|been shipped)/i,
    /order (?:of|for) (.{3,60}?)(?: has| is|$)/i,
  ];
  for (const p of patterns) {
    const m = p.exec(s);
    if (m && !/^(?:your )?(?:order|package|item|shipment)s?$/i.test(m[1]!.trim())) return m[1]!.trim();
  }
  return undefined;
}

function shipperFromBody(body: string): string | undefined {
  const m = /(?:^|\n)\s*(?:shipper|shipped from|from|sender|merchant)\s*:?\s*\n?\s*([^\n]{2,60})/i.exec(body);
  const v = m?.[1]?.trim();
  if (!v || /@|http|^\d|^your/i.test(v)) return undefined;
  return v;
}

/**
 * Amazon's tracking page for one shipment. "Track package" links carry orderId + shipmentId,
 * which name a single shipment (an order can ship in several); we keep just those and drop the
 * ref/vt tracking junk. Amazon Shipping (third-party sellers) links to track.amazon.com instead;
 * that one is kept whole, since its query string may be what lets it open without signing in.
 */
export function amazonTrackUrl(text: string): string | undefined {
  // Plain-text bodies can wrap a long <link> across lines.
  let raw = text.replace(/&amp;/g, "&").replace(/<https?:[^>]*>/g, (m) => m.replace(/\s+/g, ""));
  // Amazon's mail wraps every link in a gp/r.html redirect with the real destination in U=.
  for (const m of raw.matchAll(/https:\/\/www\.amazon\.com\/gp\/r\.html\?[^\s"'<>)]+/gi)) {
    try {
      const dest = new URL(m[0]).searchParams.get("U");
      if (dest) raw += `\n${dest}`;
    } catch { /* not a URL after all */ }
  }
  const pt = /https:\/\/www\.amazon\.com\/progress-tracker\/package[^\s"'<>)]*/i.exec(raw)?.[0];
  if (pt) {
    const q = new URL(pt).searchParams;
    const orderId = q.get("orderId"), shipmentId = q.get("shipmentId");
    if (orderId && shipmentId) {
      const idx = q.get("packageIndex") ?? "0";
      return `https://www.amazon.com/progress-tracker/package?orderId=${encodeURIComponent(orderId)}&shipmentId=${encodeURIComponent(shipmentId)}&packageIndex=${encodeURIComponent(idx)}`;
    }
  }
  return /https:\/\/track\.amazon\.com\/tracking\/[^\s"'<>)]+/i.exec(raw)?.[0];
}

/**
 * The date relative words like "today" refer to. A message you forward by hand arrives days
 * later, so its "Arriving today" means the day of the original, named in the forwarded header.
 */
export function referenceDate(email: Pick<InboundEmail, "text" | "receivedAt">): Date {
  return forwardedDate(email)?.date ?? email.receivedAt;
}

/** The forwarded header's date. Most name no zone ("Tue, Nov 24, 2026 at 9:05 PM"): that clock time is kept as UTC. */
function forwardedDate(email: Pick<InboundEmail, "text" | "receivedAt">): { date: Date; zoned: boolean } | undefined {
  const m = /-{5,}\s*Forwarded message\s*-{5,}[\s\S]{0,400}?^Date:\s*([^\n]+)$/im.exec(email.text ?? "");
  if (!m) return undefined;
  const s = m[1]!.replace(/\s+at\s+/i, " ").trim();
  const zoned = /(?:[+-]\d{2}:?\d{2}|\b(?:GMT|UTC|[ECMP][SD]T)|\dZ)(?:\s*\([^)]*\))?$/i.test(s);
  const date = new Date(zoned ? s : `${s} UTC`);
  return !isNaN(date.getTime()) && date.getTime() < email.receivedAt.getTime() ? { date, zoned } : undefined;
}

/** The day (YYYY-MM-DD) "today" means in an email, where the user is. */
export function referenceDay(email: Pick<InboundEmail, "text" | "receivedAt">, timeZone?: string): string {
  const f = forwardedDate(email);
  // A clock time with no zone already names the day.
  return ymd(f && !f.zoned ? f.date : localNoon(f?.date ?? email.receivedAt, timeZone));
}

/** The shipmentId in an Amazon progress-tracker URL, if any. */
export function amazonShipmentId(url: string | null | undefined): string | undefined {
  return url ? /[?&]shipmentId=([^&]+)/.exec(url)?.[1] : undefined;
}

function orderNumberFrom(s: string): string | undefined {
  return /order\s*(?:#|no\.?|number)\s*:?\s*([A-Z0-9][A-Z0-9-]{4,30})/i.exec(s)?.[1];
}

// ---------------------------------------------------------------------------
// Entry point

/** A name that's the user's: same first name as OWNER_NAME (how Pirate Ship and stores greet you). */
function isOwner(name: string | undefined, ownerName: string | undefined): boolean {
  const first = (s: string | undefined) => s?.trim().split(/\s+/)[0]?.toLowerCase();
  return !!name && !!first(ownerName) && first(name) === first(ownerName);
}

/**
 * Pirate Ship payment receipts: one "Label <Recipient>: N Label Batch" row per batch. A label to
 * yourself (one you give someone to send you something) is coming to you.
 */
function pirateShipReceipt(email: InboundEmail, body: string, opts: ParseOptions): ParseResult | undefined {
  if (!/@pirateship\.com$/i.test(email.fromAddress) || !/^receipt for/i.test(email.subject)) return undefined;
  const shipments: ParsedShipment[] = [];
  for (const m of body.matchAll(/\bLabel\s+(.{2,60}?):\s*(\d+)\s+Label Batch/g)) {
    const to = m[1]!.trim();
    const n = Number(m[2]);
    const toMe = isOwner(to, opts.ownerName);
    shipments.push({
      title: toMe ? (n > 1 ? `${n} labels to you` : "Label to you") : n > 1 ? `${n} labels to ${to}` : `Label to ${to}`,
      merchant: to,
      direction: toMe ? "inbound" : "outbound",
      status: "label_created",
      statusText: "Label purchased",
      confidence: "low",
    });
  }
  return { kind: "merchant", parser: "pirateship-receipt", shipments, final: true };
}

/**
 * Pirate Ship's "Your shipment is on its way!" goes from ship@pirateship.com under the
 * shipper's name. From a seller it's the user's inbound package; when the shipper is the
 * user (a BCC copy of their own tracking email), it's outbound to the "Dear …" recipient.
 * Addressed to the user, it's coming to them, whoever the label says sent it.
 */
function pirateShipNotice(email: InboundEmail, body: string, opts: ParseOptions): ParseResult | undefined {
  if (email.fromAddress.toLowerCase() !== "ship@pirateship.com") return undefined;
  const candidates = findTrackingNumbers(body, email.html ?? "");
  if (!candidates.length) return undefined;
  const sender = email.fromName.trim();
  const recipient = /\bDear ([A-Z][\w'-]+(?: [A-Z][\w'-]+)?)/.exec(body)?.[1];
  const toMe = isOwner(recipient, opts.ownerName);
  const fromMe = isOwner(sender, opts.ownerName);
  const mine = fromMe && !toMe;
  const ships = /will ship on (\d{1,2}\/\d{1,2}\/\d{2,4})/i.exec(body)?.[1];
  return {
    kind: "merchant",
    parser: mine ? "pirateship-mine" : toMe && fromMe ? "pirateship-to-me" : "pirateship-seller",
    final: true,
    shipments: candidates.map((c) => ({
      trackingNumber: c.number,
      carrier: c.carrier,
      title: mine ? `Package to ${recipient ?? "recipient"}` : fromMe ? "Package to you" : `Package from ${sender}`,
      merchant: mine ? recipient : fromMe ? undefined : sender,
      direction: mine ? "outbound" : "inbound",
      status: "label_created",
      statusText: ships ? `Ships ${ships}` : "Label created",
      confidence: "medium",
    })),
  };
}

/** Amazon shows the recipient as "Dan - RICHMOND, KY". Someone else's name means a gift: returns it. */
function giftRecipient(body: string, ownerName?: string): string | undefined {
  const first = ownerName?.trim().split(/\s+/)[0]?.toLowerCase();
  if (!first) return undefined;
  const m = /\b([A-Z][a-zA-Z'-]+) - [A-Z][A-Z .'-]+, [A-Z]{2}\b/.exec(body);
  return m && m[1]!.toLowerCase() !== first ? m[1] : undefined;
}

/**
 * USPS Informed Delivery's Daily Digest. Packages sit under section headings ("Expected Today",
 * "Expected 1-2 Days" with an "Estimated Delivery on" date, "Awaiting From Sender", "Outbound"),
 * and the digest's own date is not an ETA. Read section by section; Claude isn't needed.
 */
function informedDelivery(email: InboundEmail, body: string, opts: ParseOptions): ParseResult | undefined {
  if (!/informeddelivery\.usps\.com$/i.test(email.fromAddress)) return undefined;
  const text = email.html ? htmlToText(email.html) : body;
  // "Today's Deliveries: 12/02/2026" in the text part; the receive date otherwise.
  const dm = /Today's Deliveries:\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/i.exec(`${body}\n${text}`);
  const ref = dm ? new Date(Date.UTC(Number(dm[3]), Number(dm[1]) - 1, Number(dm[2]), 12)) : localNoon(email.receivedAt, opts.timeZone);
  const today = dm ? `${dm[3]}-${dm[1]!.padStart(2, "0")}-${dm[2]!.padStart(2, "0")}` : ymd(ref);

  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const start = lines.findIndex((l) => /^PACKAGES$/i.test(l));
  if (start < 0) {
    // A layout we don't know: keep the numbers, claim no dates or statuses.
    const shipments = findTrackingNumbers(`${body}\n${text}`, email.html ?? "")
      .filter((c) => c.carrier === "usps")
      .map((c): ParsedShipment => ({ trackingNumber: c.number, carrier: "usps", direction: "inbound", confidence: "medium" }));
    return { kind: "carrier_notice", parser: "usps-informed-delivery", shipments, final: true };
  }

  type Section = "today" | "soon" | "awaiting" | "outbound" | undefined;
  let section: Section;
  let from: string | undefined;
  const byNumber = new Map<string, ParsedShipment>();
  let last: ParsedShipment | undefined;
  for (const line of lines.slice(start + 1)) {
    if (/^Expected Today$/i.test(line)) section = "today";
    else if (/^Expected \d/i.test(line)) section = "soon";
    else if (/^Awaiting From Sender$/i.test(line)) section = "awaiting";
    else if (/^Outbound$/i.test(line)) section = "outbound";
    else if (/^Informed Delivery/i.test(line)) break;
    else if (/^FROM:/i.test(line)) from = line.replace(/^FROM:\s*/i, "").replace(/\s+\.\s+/g, ".").trim() || undefined;
    else if (/^Estimated Delivery on:/i.test(line) && last) last.etaDate = parseLooseDate(line.replace(/^[^:]+:\s*/, ""), ref) ?? last.etaDate;
    else if (/^\d{20,34}$/.test(line) && section) {
      if (byNumber.has(line)) continue;
      const sender = from && !LABEL_SERVICE.test(from) ? from : undefined;
      last = {
        trackingNumber: line,
        carrier: "usps",
        title: sender,
        merchant: sender,
        direction: section === "outbound" ? "outbound" : "inbound",
        status: section === "awaiting" ? "label_created" : "in_transit",
        statusText: section === "awaiting" ? "Awaiting from sender" : undefined,
        etaDate: section === "today" ? today : undefined,
        confidence: "high",
      };
      byNumber.set(line, last);
      from = undefined;
    }
  }
  return { kind: "carrier_notice", parser: "usps-informed-delivery", shipments: [...byNumber.values()], final: true };
}

export function parseEmail(email: InboundEmail, opts: ParseOptions = {}): ParseResult {
  const body = bodyText(email);
  const from = email.fromAddress.toLowerCase();

  // Gmail's forwarding-address confirmation.
  if (from === "forwarding-noreply@google.com") {
    const code = /confirmation code:\s*(\d{6,12})/i.exec(body)?.[1] ?? /\(#(\d{6,12})\)/.exec(email.subject)?.[1];
    const link = /(https:\/\/mail(?:-settings)?\.google\.com\/mail\/[^\s"<>]+)/.exec(`${body}\n${email.html}`)?.[1];
    const forwarder = /^(\S+@\S+) has requested/m.exec(body)?.[1];
    return { kind: "gmail_verification", parser: "gmail", verification: { code, link, forwarder }, shipments: [] };
  }

  const pirate = pirateShipReceipt(email, body, opts) ?? pirateShipNotice(email, body, opts);
  if (pirate) return pirate;
  const digest = informedDelivery(email, body, opts);
  if (digest) return digest;

  // Some senders (USPS Informed Delivery) keep tracking numbers only in the HTML part.
  const htmlText = email.html ? htmlToText(email.html) : "";
  const scanText = htmlText && htmlText !== body ? `${body}\n${htmlText}` : body;
  const candidates = findTrackingNumbers(scanText, email.html ?? "");
  const head = `${email.subject}\n${body.slice(0, 1500)}`;
  // The subject is the sender's own summary, so it wins over body text.
  const fromSubject = statusFromText(email.subject);
  const { status, text: statusText } = fromSubject.status ? fromSubject : statusFromText(head);
  const eta = status === "delivered" ? undefined : etaFromText(`${email.subject}\n${body}`, new Date(`${referenceDay(email, opts.timeZone)}T12:00:00Z`));
  let { direction, category } = categorize(email.subject, body, `${email.fromName} ${from}`);
  const giftTo = direction === "inbound" ? giftRecipient(body, opts.ownerName) : undefined;
  if (giftTo) {
    direction = "outbound";
    category = "gift";
  }

  const carrierSender = CARRIER_SENDERS.find(([re]) => re.test(from))?.[1];
  if (carrierSender) {
    const own = candidates.filter((c) => c.carrier === carrierSender);
    const pool = own.length ? own : candidates;
    // Carriers put the package's own number in the subject ("…on the way 385869902890") or under
    // a "Tracking ID" label; any other number in the email is a reference or order number.
    const inSubject = pool.filter((c) => normalizeTrackingNumber(email.subject).includes(c.number));
    const labelled = pool.filter((c) => c.strong);
    const list = inSubject.length ? inSubject : labelled.length ? labelled : pool;
    return {
      kind: "carrier_notice",
      parser: `carrier:${carrierSender}`,
      shipments: list.map((c) => ({
        trackingNumber: c.number,
        carrier: c.carrier,
        merchant: shipperFromBody(body),
        title: shipperFromBody(body),
        direction,
        category,
        status,
        statusText,
        etaDate: eta,
        confidence: "high",
      })),
    };
  }

  const shippingish = candidates.length > 0 || /ship|track|deliver|package|parcel|label/i.test(head);
  if (!shippingish) return { kind: "unrelated", parser: "none", shipments: [] };

  // On an outgoing package, merchant is the recipient.
  const merchant = giftTo ?? merchantFrom(email);
  const title = titleFromSubject(email.subject) ?? merchant;
  const orderNumber = orderNumberFrom(`${email.subject}\n${body}`);
  // Amazon's own mail, or one you forwarded by hand ("From: Amazon.com <shipment-tracking@amazon.com>" in the body).
  const fromAmazon = /amazon\.com$/i.test(from) || /^\s*From:[^\n]*@(?:[\w-]+\.)*amazon\.com\b/im.test(body);
  const trackUrl = fromAmazon ? amazonTrackUrl(`${body}\n${email.html ?? ""}`) : undefined;
  const withUrl = (list: ParsedShipment[]) => (trackUrl ? list.map((x) => ({ ...x, trackUrl })) : list);
  return {
    kind: "merchant",
    parser: "merchant",
    shipments: withUrl(candidates.length
      ? candidates.map((c) => ({
          trackingNumber: c.number,
          carrier: c.carrier,
          title,
          merchant,
          orderNumber,
          direction,
          category,
          status: status ?? "in_transit",
          statusText,
          etaDate: eta,
          confidence: c.strong && title !== merchant ? "medium" : "low",
        }))
      : // Shipping-related but no tracking number yet (e.g. "order confirmed").
        [{ title, merchant, orderNumber, direction, category, status: status ?? "label_created", statusText, etaDate: eta, confidence: "low" }]),
  };
}
