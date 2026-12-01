// Reads a Junecloud Deliveries export (.deliveries: a JSON array of packages) into
// rows Inbound can store. Pure, so Node tests can run it.
//
// Field notes from a real 1,609-package export:
// - Timestamps are Unix seconds. Package dates are "YYYY-MM-DD" or a full ISO timestamp.
// - `dateString`/`deliveredDateString` hold the *expected* date while a package moves, so
//   a date only means "delivered" with a delivered signal: the "checkmark" icon, a status
//   line saying delivered, Mark Complete, or the package being archived with a past date.
// - `status` is the carrier's last line, "Description: Location".
// - Amazon entries (from www.amazon.com[/url]) carry an order number, not a tracking number,
//   and the item name sits in packages[0].name.
// - The same number can appear twice (once from an email, once added by hand); those merge.
// - Number-less "other" entries are stray emails (newsletters, account notices) and are skipped.
import { passesChecksum } from "../carriers/checksum.ts";
import { detectCarriers, normalizeTrackingNumber } from "../carriers/detect.ts";
import type { CarrierId, ShipmentStatus } from "../carriers/types.ts";

export interface ImportRow {
  importRef: string; // Deliveries uuid, for de-duplication on re-import
  title: string;
  carrier: CarrierId | null;
  trackingNumber: string | null;
  orderNumber: string | null;
  merchant: string | null;
  status: ShipmentStatus;
  statusText: string | null;
  lastLocation: string | null;
  deliveredAt: string | null;
  etaDate: string | null;
  archived: boolean;
  archivedAt: string | null;
  createdAt: string;
  carrierUrl: string | null;
}

export interface ImportReport {
  rows: ImportRow[];
  skipped: { removed: number; noNumber: number; merged: number };
}

const HOSTS: [RegExp, CarrierId][] = [
  [/(^|\.)ups\.com$/i, "ups"],
  [/(^|\.)fedex\.com$/i, "fedex"],
  [/(^|\.)usps\.com$/i, "usps"],
];

const iso = (secs: unknown) => (typeof secs === "number" && secs > 0 ? new Date(secs * 1000).toISOString() : null);
/** "2026-11-17" or "2026-11-17T13:09:14-05:00" → { day, at } */
function pkgDate(s: unknown): { day: string; at: string } | null {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(s)) return null;
  const day = s.slice(0, 10);
  const t = s.length > 10 ? Date.parse(s) : NaN;
  return { day, at: Number.isNaN(t) ? `${day}T12:00:00.000Z` : new Date(t).toISOString() };
}

function carrierOf(from: string, number: string | null): CarrierId | null {
  for (const [re, id] of HOSTS) if (re.test(from)) return id;
  if (!number) return null;
  return detectCarriers(number).find((c) => passesChecksum(c, number)) ?? null;
}

const isAmazon = (from: string) => /amazon\.com/i.test(from);
/** Subject-line names from email capture, worse than a hand-typed or item name. */
const looksLikeSubject = (n: string) =>
  !n || /\b(your|order|shipped|shipment|delivery|delivered|has shipped|on (?:its|the) way|tracking)\b/i.test(n);

/** Email-capture leftovers: "Shipped 1 item: X", "Shipped: \"X...\"", "X ... just shipped". */
export function cleanTitle(t: string): string {
  let out = t
    .replace(/^shipped(?: \d+ items?)?:\s*/i, "")
    .replace(/^your amazon\.com order of\s*/i, "")
    .replace(/\s*(?:\.\.\.|…)?\s*(?:has |have )?just shipped!?$/i, (m) => (/\.\.\.|…/.test(m) ? "…" : ""))
    .replace(/\s+and \d+ other items?$/i, "")
    .trim();
  out = out.replace(/^["“](.*?)["”]\.?$/, "$1").replace(/(?:\.\.\.|…)$/, "…").trim();
  return out || t;
}

function splitStatus(line: unknown): { text: string | null; location: string | null } {
  if (typeof line !== "string" || !line.trim()) return { text: null, location: null };
  const i = line.lastIndexOf(": ");
  if (i < 0) return { text: line.trim(), location: null };
  return { text: line.slice(0, i).replace(/\.$/, "").trim(), location: line.slice(i + 2).trim() || null };
}

function toRow(item: any, now: Date): ImportRow | null {
  const from = typeof item.from === "string" ? item.from : "";
  const pkg = item.data?.packages?.[0] ?? {};
  const url: string | null = typeof item.data?.url === "string" ? item.data.url : null;
  const rawNo = typeof item.no === "string" ? item.no.trim() : "";

  let trackingNumber: string | null = null;
  let orderNumber: string | null = null;
  if (isAmazon(from)) {
    orderNumber = rawNo || /orderI[dD]=([\d-]+)/.exec(url ?? item.extra ?? "")?.[1] || null;
  } else if (rawNo) {
    trackingNumber = normalizeTrackingNumber(rawNo);
  }
  if (!trackingNumber && !orderNumber) return null;

  const carrier = trackingNumber ? carrierOf(from, trackingNumber) : null;
  const archived = Boolean(item.archived || item.markedComplete);
  const { text: statusText, location } = splitStatus(pkg.status);
  const date = pkgDate(pkg.deliveredDateString) ?? pkgDate(pkg.dateString) ?? pkgDate(item.date);
  const today = now.toISOString().slice(0, 10);
  const signalled =
    pkg.icon === "checkmark" || /\bdelivered\b/i.test(statusText ?? "") || Boolean(item.markedComplete);
  const delivered = signalled || (archived && date !== null && date.day <= today);

  // Deliveries has no creation date; the earliest timestamp it kept is the best proxy.
  const shipped = pkgDate(pkg.shippedDateString);
  const times = [shipped?.at, iso(item.data?.statusChangedDate), iso(item.modified), iso(item.data?.refreshDate), delivered ? date?.at : null]
    .filter((t): t is string => Boolean(t))
    .sort();
  const createdAt = times[0] ?? now.toISOString();

  const name = typeof item.name === "string" ? item.name.replace(/【[^】]*】/g, "").replace(/[⁦⁩]/g, "").trim() : "";
  const itemName = typeof pkg.name === "string" ? pkg.name.trim() : "";
  const title = cleanTitle(looksLikeSubject(name) && itemName ? itemName : name || itemName || trackingNumber || orderNumber || "Package").slice(0, 120);

  return {
    importRef: item.uuid,
    title,
    carrier,
    trackingNumber,
    orderNumber,
    merchant: isAmazon(from) ? "Amazon" : null,
    status: delivered ? "delivered" : statusText && /out for delivery/i.test(statusText) ? "out_for_delivery" : "unknown",
    statusText,
    lastLocation: location,
    deliveredAt: delivered && date ? date.at : null,
    etaDate: delivered ? null : (date?.day ?? null),
    archived,
    archivedAt: archived ? (iso(item.modified) ?? createdAt) : null,
    createdAt,
    carrierUrl: url,
  };
}

/** Two entries for one number: keep the better name, the delivered facts, the earliest start. */
function merge(a: { row: ImportRow; item: any }, b: { row: ImportRow; item: any }): { row: ImportRow; item: any } {
  const named = (x: typeof a) => (x.item.source?.type === 1 || looksLikeSubject(x.row.title) ? 0 : 1);
  const [keep, other] = named(b) > named(a) ? [b, a] : [a, b];
  const done = [keep.row, other.row].find((r) => r.status === "delivered");
  return {
    item: keep.item,
    row: {
      ...keep.row,
      status: done?.status ?? keep.row.status,
      deliveredAt: done?.deliveredAt ?? keep.row.deliveredAt,
      etaDate: done ? null : keep.row.etaDate,
      statusText: done?.statusText ?? keep.row.statusText ?? other.row.statusText,
      lastLocation: done?.lastLocation ?? keep.row.lastLocation ?? other.row.lastLocation,
      archived: keep.row.archived && other.row.archived,
      archivedAt: keep.row.archived && other.row.archived ? keep.row.archivedAt : null,
      createdAt: keep.row.createdAt < other.row.createdAt ? keep.row.createdAt : other.row.createdAt,
    },
  };
}

export function parseDeliveriesExport(input: unknown, now = new Date()): ImportReport {
  if (!Array.isArray(input)) throw new Error("not a Deliveries export (expected a JSON array)");
  const skipped = { removed: 0, noNumber: 0, merged: 0 };
  const byKey = new Map<string, { row: ImportRow; item: any }>();

  for (const item of input as any[]) {
    if (!item || typeof item !== "object" || typeof item.uuid !== "string") continue;
    if (item.removed) {
      skipped.removed++;
      continue;
    }
    const row = toRow(item, now);
    if (!row) {
      skipped.noNumber++;
      continue;
    }
    const key = row.trackingNumber ? `t:${row.trackingNumber}` : `u:${row.importRef}`;
    const prev = byKey.get(key);
    if (prev) skipped.merged++;
    byKey.set(key, prev ? merge(prev, { row, item }) : { row, item });
  }
  return { rows: [...byKey.values()].map((x) => x.row), skipped };
}
