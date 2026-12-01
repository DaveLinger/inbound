// Reads a Junecloud Deliveries export (.deliveries: a JSON array of packages) into
// rows Inbound can store. Pure, so Node tests can run it.
//
// Field notes from real exports: timestamps are Unix seconds; `dateString` and
// `deliveredDateString` both hold the *expected* date while a package is moving,
// so a date only means "delivered" once the package is archived/complete or the
// carrier icon says delivered and the date has passed.
import { passesChecksum } from "../carriers/checksum.ts";
import { detectCarriers, normalizeTrackingNumber } from "../carriers/detect.ts";
import type { CarrierId, ShipmentStatus } from "../carriers/types.ts";

export interface ImportRow {
  importRef: string; // Deliveries uuid, for de-duplication on re-import
  title: string;
  carrier: CarrierId | null;
  trackingNumber: string | null;
  status: ShipmentStatus;
  deliveredAt: string | null;
  etaDate: string | null;
  archived: boolean;
  archivedAt: string | null;
  createdAt: string;
  carrierUrl: string | null;
}

const HOSTS: [RegExp, CarrierId][] = [
  [/(^|\.)ups\.com$/i, "ups"],
  [/(^|\.)fedex\.com$/i, "fedex"],
  [/(^|\.)usps\.com$/i, "usps"],
];

const iso = (secs: unknown) =>
  typeof secs === "number" && secs > 0 ? new Date(secs * 1000).toISOString() : null;
const ymd = (s: unknown) => (typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null);

function carrierOf(from: unknown, number: string | null): CarrierId | null {
  if (typeof from === "string") for (const [re, id] of HOSTS) if (re.test(from)) return id;
  if (!number) return null;
  const candidates = detectCarriers(number);
  return candidates.find((c) => passesChecksum(c, number)) ?? null;
}

export function parseDeliveriesExport(input: unknown, now = new Date()): ImportRow[] {
  if (!Array.isArray(input)) throw new Error("not a Deliveries export (expected a JSON array)");
  const today = now.toISOString().slice(0, 10);
  const rows: ImportRow[] = [];

  for (const item of input as any[]) {
    if (!item || typeof item !== "object" || item.removed) continue;
    const uuid = typeof item.uuid === "string" ? item.uuid : null;
    if (!uuid) continue;

    const number = typeof item.no === "string" && item.no.trim() ? normalizeTrackingNumber(item.no) : null;
    const carrier = carrierOf(item.from, number);
    const pkg = item.data?.packages?.[0] ?? {};
    const archived = Boolean(item.archived || item.markedComplete);
    const dateGuess = ymd(pkg.deliveredDateString) ?? ymd(pkg.dateString) ?? ymd(item.date);
    const iconDelivered = typeof pkg.icon === "string" && /deliver/i.test(pkg.icon);
    const delivered =
      Boolean(item.markedComplete) || ((archived || iconDelivered) && dateGuess !== null && dateGuess <= today);

    // Deliveries has no creation date; the earliest timestamp it kept is the best proxy.
    const times = [
      ymd(pkg.shippedDateString) && `${pkg.shippedDateString}T12:00:00.000Z`,
      iso(item.data?.statusChangedDate),
      iso(item.modified),
      iso(item.data?.refreshDate),
      delivered && dateGuess ? `${dateGuess}T12:00:00.000Z` : null,
    ].filter((t): t is string => Boolean(t));
    const createdAt = times.sort()[0] ?? now.toISOString();

    const name = typeof item.name === "string" ? item.name.replace(/【[^】]*】/g, "").trim() : "";
    rows.push({
      importRef: uuid,
      title: name || number || "Package",
      carrier,
      trackingNumber: number,
      status: delivered ? "delivered" : "unknown",
      deliveredAt: delivered && dateGuess ? `${dateGuess}T12:00:00.000Z` : null,
      etaDate: delivered ? null : dateGuess,
      archived,
      archivedAt: archived ? (iso(item.modified) ?? createdAt) : null,
      createdAt,
      carrierUrl: typeof item.data?.url === "string" ? item.data.url : null,
    });
  }
  return rows;
}
