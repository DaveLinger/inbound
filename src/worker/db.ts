import type { ClaudeUsage } from "../ingest/llm.ts";
// D1 data access. Kept to plain SQL so it ports to SQLite (better-sqlite3)
// if Inbound ever moves to a Docker container.
import type { CarrierId, ShipmentStatus, TrackingResult } from "../carriers/types.ts";
import type { ImportRow } from "../ingest/deliveries-import.ts";
import { amazonShipmentId, type Category, type Direction, type ParsedShipment } from "../ingest/parse.ts";
import { titleFromItems, type ClientItem, type ClientUpdate } from "./client-update.ts";
import { tidyScan, webTrackUrl } from "../carriers/web-read.ts";
import { needsPageRead, webCheckDue } from "./cadence.ts";

/**
 * A person on this server. Branded so a stray number can't be passed where a user is meant: one
 * comes only from signing in (auth), a row already loaded for that person, or OWNER.
 * Every query on a per-person table filters by it (test/isolation.test.ts checks).
 */
export type Uid = number & { readonly __uid: true };
/** The server's owner; on a self-hosted server, the only person. */
export const OWNER = 1 as Uid;
export const asUid = (n: number) => n as Uid;

export interface Shipment {
  id: string;
  user_id: Uid;
  title: string;
  carrier: CarrierId | null;
  /** A carrier Inbound can't track ("DHL"), shown instead; `carrier` is null then. */
  carrier_name: string | null;
  tracking_number: string | null;
  direction: Direction;
  category: Category | null;
  merchant: string | null;
  counterparty: string | null;
  order_number: string | null;
  status: ShipmentStatus;
  status_text: string | null;
  eta_date: string | null;
  eta_window: string | null;
  eta_source: string | null;
  delivered_at: string | null;
  last_location: string | null;
  last_event_at: string | null;
  carrier_url: string | null;
  needs_review: number;
  created_via: string;
  source_email_id: string | null;
  linked_shipment_id: string | null;
  next_poll_at: string | null;
  last_polled_at: string | null;
  last_poll_error: string | null;
  /** "17track" once registered there as a fallback. */
  aggregator: string | null;
  /** Source uuid for rows imported from a Deliveries export. */
  import_ref: string | null;
  /** When a native app last read this package's page (Amazon), and why it couldn't. */
  client_checked_at: string | null;
  client_error: string | null;
  /** 1 once you've renamed it, so an app's item name won't overwrite your title. */
  title_locked: number;
  /** JSON array of { name, quantity, image_url?, asin? } from an app's read of Amazon. */
  items: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface EventRow {
  shipment_id: string;
  timestamp: string;
  status: ShipmentStatus;
  description: string;
  location: string | null;
  carrier_code: string | null;
  source: string;
}

const now = () => new Date().toISOString();

/** How far along each status is, so an email can't move a package back. */
const STAGE: Record<ShipmentStatus, number> = { unknown: 0, label_created: 1, in_transit: 2, exception: 2, out_for_delivery: 3, ready_for_pickup: 4, delivered: 5 };

/** History wording for an email that gave a status but no words of its own. */
const STATUS_WORDS: Record<ShipmentStatus, string> = {
  unknown: "Update",
  label_created: "Label created",
  in_transit: "In transit",
  exception: "Delivery problem",
  out_for_delivery: "Out for delivery",
  ready_for_pickup: "Ready for pickup",
  delivered: "Delivered",
};

const TZ = "America/New_York";

/** The local day (YYYY-MM-DD) of a moment. */
export const localDay = (ms: number, tz = TZ) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(ms));

/** Whether a package marked out for delivery went out today: an out-for-delivery scan today, or its last scan was. */
function outToday(s: Shipment, r: TrackingResult, nowMs = Date.now()): boolean {
  const today = localDay(nowMs);
  const isToday = (ts: string | null | undefined) => !!ts && localDay(eventMs(ts, TZ)) === today;
  return r.events.some((e) => e.status === "out_for_delivery" && isToday(e.timestamp)) || isToday(s.last_event_at);
}

/**
 * An event time in milliseconds. USPS sends the scan's local time with no zone; it's read in `tz`
 * so it sorts against times that carry one (email and device updates are UTC).
 */
export function eventMs(ts: string, tz: string): number {
  if (/T.*([zZ]|[+-]\d\d:?\d\d)$/.test(ts)) return Date.parse(ts);
  const asUtc = Date.parse(ts + "Z");
  if (Number.isNaN(asUtc)) return 0;
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(new Date(asUtc));
    const n = (t: string) => Number(parts.find((x) => x.type === t)?.value ?? 0);
    const offset = Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second")) - asUtc;
    return asUtc - offset;
  } catch {
    return asUtc;
  }
}

export async function listShipments(db: D1Database, uid: Uid, opts: { archived?: boolean } = {}): Promise<Shipment[]> {
  // started_at: the first real carrier scan (not just "label created"), for the progress fill.
  const sql = opts.archived
    ? "SELECT * FROM shipments WHERE user_id = ? AND archived_at IS NOT NULL ORDER BY julianday(COALESCE(delivered_at, archived_at)) DESC, created_at DESC, id"
    : `SELECT s.*, (SELECT MIN(e.timestamp) FROM events e
                     WHERE e.shipment_id = s.id AND e.status NOT IN ('label_created', 'unknown')) AS started_at
       FROM shipments s WHERE s.user_id = ? AND s.archived_at IS NULL
       ORDER BY CASE s.status WHEN 'delivered' THEN 1 ELSE 0 END,
                s.eta_date IS NULL, s.eta_date, s.created_at DESC`;
  const { results } = await db.prepare(sql).bind(uid).all<Shipment>();
  return results;
}

/** The Packages dashboard's activity feed: latest tracking events on active packages. */
export async function dashboardStats(db: D1Database, uid: Uid) {
  const { results } = await db
    .prepare(
      `SELECT e.timestamp, e.status, e.description, e.location, s.id AS shipment_id, s.title, s.carrier, s.direction
         FROM events e JOIN shipments s ON s.id = e.shipment_id
        WHERE s.user_id = ? AND s.archived_at IS NULL ORDER BY julianday(e.timestamp) DESC LIMIT 7`,
    )
    .bind(uid)
    .all<{ description: string }>();
  return { recent: results.map((e) => ({ ...e, description: tidyScan(e.description) })) };
}

/** Which bucket a package counts under in charts: its carrier, Amazon (no carrier number), or other. */
const KIND = "CASE WHEN carrier IS NOT NULL THEN carrier WHEN merchant LIKE 'Amazon%' THEN 'amazon' ELSE 'other' END";
/** When a package counts: the day it was delivered, or the day it was added if it never was. */
const WHEN = "COALESCE(delivered_at, created_at)";

/** History for the Archive screen (and the phone's Stats tab), from the whole table. */
export async function historyStats(db: D1Database, uid: Uid) {
  const [yearly, monthly, totals, busiest, recent, kinds] = await db.batch([
    db.prepare(`SELECT strftime('%Y', ${WHEN}) AS bucket, ${KIND} AS kind, COUNT(*) AS n FROM shipments WHERE user_id = ? GROUP BY 1, 2`).bind(uid),
    db.prepare(
      `SELECT strftime('%Y-%m', ${WHEN}) AS bucket, ${KIND} AS kind, COUNT(*) AS n
         FROM shipments WHERE user_id = ? AND julianday(${WHEN}) >= julianday('now', 'start of month', '-11 months') GROUP BY 1, 2`,
    ).bind(uid),
    db.prepare(
      `SELECT COUNT(*) AS total, MIN(created_at) AS since,
              SUM(strftime('%Y', ${WHEN}) = strftime('%Y', 'now')) AS this_year,
              SUM(strftime('%Y', ${WHEN}) = strftime('%Y', 'now', '-1 year')) AS last_year,
              SUM(strftime('%Y', ${WHEN}) = strftime('%Y', 'now', '-1 year')
                  AND strftime('%m-%d', ${WHEN}) <= strftime('%m-%d', 'now')) AS last_year_to_date
         FROM shipments WHERE user_id = ?`,
    ).bind(uid),
    db.prepare(`SELECT strftime('%Y-%m', ${WHEN}) AS month, COUNT(*) AS n FROM shipments WHERE user_id = ? GROUP BY 1 ORDER BY 2 DESC LIMIT 1`).bind(uid),
    db.prepare(
      `SELECT id, title, carrier, merchant, direction, delivered_at FROM shipments
        WHERE user_id = ? AND delivered_at IS NOT NULL ORDER BY julianday(delivered_at) DESC LIMIT 8`,
    ).bind(uid),
    db.prepare(`SELECT ${KIND} AS kind, COUNT(*) AS n FROM shipments WHERE user_id = ? GROUP BY 1`).bind(uid),
  ]);
  return {
    yearly: yearly!.results,
    monthly: monthly!.results,
    totals: totals!.results[0],
    busiest: busiest!.results[0] ?? null,
    recent: recent!.results,
    kinds: kinds!.results,
  };
}

/** Someone else's package reads as missing. */
export async function getShipment(db: D1Database, uid: Uid, id: string): Promise<Shipment | null> {
  return db.prepare("SELECT * FROM shipments WHERE id = ? AND user_id = ?").bind(id, uid).first<Shipment>();
}

/** The email a shipment came from (or first matched), for the detail panel's Source line. */
export async function getSourceEmail(db: D1Database, uid: Uid, id: string | null) {
  if (!id) return null;
  return db
    .prepare("SELECT id, received_at, from_header, envelope_from, subject FROM emails WHERE id = ? AND user_id = ?")
    .bind(id, uid)
    .first<{ id: string; received_at: string; from_header: string | null; envelope_from: string | null; subject: string | null }>();
}

export async function findByTracking(db: D1Database, uid: Uid, trackingNumber: string): Promise<Shipment | null> {
  return db.prepare("SELECT * FROM shipments WHERE user_id = ? AND tracking_number = ?").bind(uid, trackingNumber).first<Shipment>();
}

/**
 * Number-less entries matched by order number. One Amazon order can ship in several boxes, each
 * with its own shipmentId: an email naming a shipmentId matches the entry with that id, or an
 * entry that has none yet (from the "Ordered" email), but never a different shipment of the order.
 * A store's number-less email ("Your package has been delivered") with no shipmentId also matches
 * a package we already track by number.
 */
export async function findByOrderNumber(db: D1Database, uid: Uid, orderNumber: string, shipmentId?: string): Promise<Shipment | null> {
  const all = (
    await db
      .prepare("SELECT * FROM shipments WHERE user_id = ? AND order_number = ? ORDER BY created_at")
      .bind(uid, orderNumber)
      .all<Shipment>()
  ).results;
  const untracked = all.filter((r) => !r.tracking_number);
  // The same shipmentId is the same box even once archived (a late or hand-forwarded email);
  // looser matches only consider packages still in the list.
  const exact = shipmentId ? untracked.find((r) => amazonShipmentId(r.carrier_url) === shipmentId) : undefined;
  if (exact) return exact;
  const rows = untracked.filter((r) => !r.archived_at);
  if (shipmentId) return rows.find((r) => !amazonShipmentId(r.carrier_url)) ?? null;
  return rows[0] ?? all.find((r) => !r.archived_at) ?? null;
}

/**
 * An outbound entry with no tracking number yet (a Pirate Ship receipt) whose recipient
 * matches by first name: the tracking email that follows supplies its number.
 */
export async function findLabelAwaitingNumber(db: D1Database, uid: Uid, recipient: string, direction: "inbound" | "outbound" = "outbound"): Promise<Shipment | null> {
  const first = recipient.trim().split(/\s+/)[0];
  if (!first) return null;
  const since = new Date(Date.now() - 14 * 86400_000).toISOString();
  return db
    .prepare(
      `SELECT * FROM shipments
       WHERE user_id = ? AND direction = ? AND tracking_number IS NULL AND archived_at IS NULL
         AND created_at >= ? AND (merchant = ? OR merchant LIKE ?)
       ORDER BY created_at DESC LIMIT 1`,
    )
    .bind(uid, direction, since, first, `${first} %`)
    .first<Shipment>();
}

export async function attachTrackingNumber(db: D1Database, uid: Uid, id: string, carrier: string | null, trackingNumber: string) {
  await db
    .prepare(
      "UPDATE shipments SET tracking_number = ?, carrier = COALESCE(?, carrier), needs_review = 0, next_poll_at = CASE WHEN COALESCE(?, carrier) IS NULL THEN NULL ELSE ? END, updated_at = ? WHERE id = ? AND user_id = ?",
    )
    .bind(trackingNumber, carrier, carrier, now(), now(), id, uid)
    .run();
  return getShipment(db, uid, id);
}

/**
 * The carrier's API can't track this package, so the apps read the carrier's website instead
 * (see webQueue). The poller leaves it alone from then on.
 */
export async function handToApps(db: D1Database, s: Shipment) {
  const ts = now();
  await db
    .prepare("UPDATE shipments SET aggregator = 'web', next_poll_at = NULL, last_poll_error = NULL, updated_at = ? WHERE id = ? AND user_id = ?")
    .bind(ts, s.id, s.user_id)
    .run();
}

/**
 * Packages the apps should look up on the carrier's website now, least recently checked first:
 * the ones handed to them, and 17TRACK ones that 17TRACK isn't keeping current.
 */
export async function webQueue(db: D1Database, uid: Uid, now_ = Date.now(), tz = "America/New_York") {
  const { results } = await db
    .prepare(
      `SELECT id, title, carrier, tracking_number, status, eta_date, created_at, client_checked_at, client_error, aggregator, last_event_at
         FROM shipments
        WHERE user_id = ? AND archived_at IS NULL AND aggregator IN ('web', '17track') AND status != 'delivered' AND tracking_number IS NOT NULL
        ORDER BY client_checked_at IS NOT NULL, client_checked_at`,
    )
    .bind(uid)
    .all<{ id: string; title: string; carrier: CarrierId; tracking_number: string; status: ShipmentStatus; eta_date: string | null; created_at: string; client_checked_at: string | null; client_error: string | null; aggregator: string; last_event_at: string | null }>();
  return results
    .filter((r) => r.aggregator === "web" || needsPageRead({ ...r, last_event_ms: r.last_event_at ? eventMs(r.last_event_at, tz) : null }, now_))
    .filter((r) => webCheckDue(r, now_))
    .map((r) => ({ id: r.id, title: r.title, carrier: r.carrier, tracking_number: r.tracking_number, url: webTrackUrl(r.carrier, r.tracking_number) }))
    .filter((r) => r.url);
}

/**
 * Reserves due packages for the device that asked, for `ms`, and returns the ids it got. Another
 * device asking in that time isn't given them. One conditional update, so two devices asking at
 * the same moment can't both win the same package.
 */
export async function claimWebItems(db: D1Database, uid: Uid, ids: string[], ms: number, now_ = Date.now()): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const nowIso = new Date(now_).toISOString();
  const { results } = await db
    .prepare(
      `UPDATE shipments SET client_claim_until = ?
        WHERE user_id = ? AND id IN (${ids.map(() => "?").join(",")}) AND (client_claim_until IS NULL OR client_claim_until <= ?)
        RETURNING id`,
    )
    .bind(new Date(now_ + ms).toISOString(), uid, ...ids, nowIso)
    .all<{ id: string }>();
  return new Set(results.map((r) => r.id));
}

/** A carrier page the app read: same as an API result, but the poller stays out of it. */
export async function applyWebRead(db: D1Database, s: Shipment, r: TrackingResult) {
  // A 17TRACK package stays on the server's schedule; the page read only fills in.
  const changed = await applyTracking(db, s, r, s.aggregator === "web" ? null : s.next_poll_at);
  const ts = now();
  await db.prepare("UPDATE shipments SET client_checked_at = ?, client_error = NULL WHERE id = ? AND user_id = ?").bind(ts, s.id, s.user_id).run();
  return changed;
}

export async function recordWebError(db: D1Database, s: Shipment, error: string) {
  const ts = now();
  await db.prepare("UPDATE shipments SET client_checked_at = ?, client_error = ?, updated_at = ? WHERE id = ? AND user_id = ?").bind(ts, error, ts, s.id, s.user_id).run();
}

export async function setAggregator(db: D1Database, s: Shipment, aggregator: string | null) {
  await db.prepare("UPDATE shipments SET aggregator = ?, updated_at = ? WHERE id = ? AND user_id = ?").bind(aggregator, now(), s.id, s.user_id).run();
}

/** Stops scheduled lookups for a package. */
export async function stopPolling(db: D1Database, s: Shipment) {
  await db.prepare("UPDATE shipments SET next_poll_at = NULL WHERE id = ? AND user_id = ?").bind(s.id, s.user_id).run();
}

export async function getEvents(db: D1Database, shipmentId: string, tz = "America/New_York"): Promise<EventRow[]> {
  const { results } = await db
    .prepare("SELECT * FROM events WHERE shipment_id = ? ORDER BY timestamp DESC")
    .bind(shipmentId)
    .all<EventRow>();
  return tidyHistory(results, tz);
}

/** An email saying what a scan already said, within this long of it, is left out of the history. */
const EMAIL_ECHO_MS = 12 * 3600_000;

/**
 * The history as shown: newest first by the actual moment (the stored text mixes zoneless carrier
 * times with UTC), carrier wording tidied, a scan read twice shown once, and an email's "Out for
 * delivery" left out when a carrier scan already said so around the same time.
 */
export function tidyHistory<T extends { timestamp: string; status: string; description: string; source: string }>(rows: T[], tz: string): T[] {
  const list = rows
    .map((e) => ({ e: { ...e, description: tidyScan(e.description) }, ms: eventMs(e.timestamp, tz) }))
    .sort((a, b) => b.ms - a.ms);
  const seen = new Set<string>();
  const scans = list.filter((x) => x.e.source !== "email");
  return list
    .filter((x) => {
      const key = `${x.ms}|${x.e.description.toLowerCase()}`;
      if (seen.has(key)) return false;
      seen.add(key);
      if (x.e.source !== "email") return true;
      return !scans.some((c) => c.e.status === x.e.status && Math.abs(c.ms - x.ms) <= EMAIL_ECHO_MS);
    })
    .map((x) => x.e);
}

export interface NewShipment {
  title: string;
  carrier?: CarrierId | null;
  carrierName?: string | null;
  trackingNumber?: string | null;
  direction?: Direction;
  category?: Category | null;
  merchant?: string | null;
  counterparty?: string | null;
  orderNumber?: string | null;
  status?: ShipmentStatus;
  statusText?: string | null;
  etaDate?: string | null;
  etaSource?: string | null;
  needsReview?: boolean;
  createdVia: "email" | "app" | "mcp" | "api" | "import";
  sourceEmailId?: string | null;
  carrierUrl?: string | null;
}

export async function createShipment(db: D1Database, uid: Uid, s: NewShipment): Promise<Shipment> {
  const id = crypto.randomUUID();
  const ts = now();
  await db
    .prepare(
      `INSERT INTO shipments (user_id, id, title, carrier, carrier_name, tracking_number, direction, category, merchant, counterparty,
         order_number, status, status_text, eta_date, eta_source, needs_review, created_via, source_email_id,
         carrier_url, next_poll_at, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .bind(
      uid,
      id,
      s.title,
      s.carrier ?? null,
      s.carrier ? null : (s.carrierName ?? null),
      s.trackingNumber ?? null,
      s.direction ?? "inbound",
      s.category ?? null,
      s.merchant ?? null,
      s.counterparty ?? null,
      s.orderNumber ?? null,
      s.status ?? "unknown",
      s.statusText ?? null,
      s.etaDate ?? null,
      s.etaDate ? (s.etaSource ?? "email") : null,
      s.needsReview ? 1 : 0,
      s.createdVia,
      s.sourceEmailId ?? null,
      s.carrierUrl ?? null,
      s.trackingNumber && s.carrier ? ts : null, // poll right away
      ts,
      ts,
    )
    .run();
  return (await getShipment(db, uid, id))!;
}

/**
 * Stores Deliveries-export rows. Archived, delivered and stale rows are never
 * scheduled for polling; they're looked up once, when first opened. Rows whose
 * uuid or carrier+number is already here are skipped.
 */
export async function insertImported(db: D1Database, uid: Uid, rows: ImportRow[]): Promise<{ inserted: number; polling: number }> {
  const ts = now();
  let inserted = 0;
  let polling = 0;
  for (let i = 0; i < rows.length; i += 50) {
    const chunk = rows.slice(i, i + 50);
    const active = chunk.map(
      (r) =>
        !r.archived && r.status !== "delivered" && !!r.carrier && !!r.trackingNumber &&
        Date.now() - Date.parse(r.createdAt) < 45 * 86400_000,
    );
    const res = await db.batch(
      chunk.map((r, j) => {
        return db
          .prepare(
            `INSERT OR IGNORE INTO shipments (user_id, id, title, carrier, tracking_number, order_number, merchant, direction,
               status, status_text, last_location, eta_date, eta_source, delivered_at, carrier_url, created_via,
               import_ref, next_poll_at, archived_at, created_at, updated_at)
             VALUES (?,?,?,?,?,?,?, 'inbound', ?,?,?,?,?,?,?, 'import', ?,?,?,?,?)`,
          )
          .bind(
            uid,
            crypto.randomUUID(),
            r.title,
            r.carrier,
            r.trackingNumber,
            r.orderNumber,
            r.merchant,
            r.status,
            r.statusText,
            r.lastLocation,
            r.etaDate,
            r.etaDate ? "import" : null,
            r.deliveredAt,
            r.carrierUrl,
            r.importRef,
            active[j] ? ts : null,
            r.archivedAt,
            r.createdAt,
            ts,
          );
      }),
    );
    res.forEach((x, j) => {
      if (!x.meta.changes) return;
      inserted++;
      if (active[j]) polling++;
    });
  }
  return { inserted, polling };
}

const EDITABLE = [
  "title",
  "carrier",
  "carrier_name",
  "tracking_number",
  "direction",
  "category",
  "merchant",
  "counterparty",
  "order_number",
  "status",
  "status_text",
  "eta_date",
  "eta_window",
  "eta_source",
  "delivered_at",
  "needs_review",
  "archived_at",
  "next_poll_at",
  "title_locked",
] as const;
export type EditableField = (typeof EDITABLE)[number];

export async function updateShipment(
  db: D1Database,
  uid: Uid,
  id: string,
  patch: Partial<Record<EditableField, string | number | null>>,
): Promise<Shipment | null> {
  const keys = Object.keys(patch).filter((k): k is EditableField => (EDITABLE as readonly string[]).includes(k));
  if (keys.length) {
    await db
      .prepare(`UPDATE shipments SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ? AND user_id = ?`)
      .bind(...keys.map((k) => patch[k] ?? null), now(), id, uid)
      .run();
  }
  return getShipment(db, uid, id);
}

/**
 * The package's number or carrier changed, so tracking starts over: who was looking it up is
 * forgotten (17TRACK has to be told about the new number) and, when it already had a number,
 * so is everything learned from the old one. An archived package keeps what it shows.
 */
export async function restartTracking(db: D1Database, s: Shipment): Promise<void> {
  const stmts = [
    db
      .prepare(
        `UPDATE shipments SET aggregator = NULL, last_poll_error = NULL, client_checked_at = NULL, client_error = NULL, client_claim_until = NULL
         WHERE id = ? AND user_id = ?`,
      )
      .bind(s.id, s.user_id),
  ];
  if (s.carrier && s.tracking_number && !s.archived_at) {
    stmts.push(
      db.prepare("DELETE FROM events WHERE shipment_id = (SELECT id FROM shipments WHERE id = ? AND user_id = ?) AND source = 'carrier'").bind(s.id, s.user_id),
      // Emails and Amazon said what they said about the package itself, so their latest word stands,
      // except "delivered": that would stop the new number from being looked up.
      db
        .prepare(
          `UPDATE shipments SET
             status = COALESCE((SELECT e.status FROM events e WHERE e.shipment_id = shipments.id AND e.status != 'delivered'
                                ORDER BY julianday(e.timestamp) DESC LIMIT 1), 'unknown'),
             status_text = NULL, delivered_at = NULL, last_location = NULL, last_event_at = NULL,
             eta_date = CASE WHEN eta_source = 'carrier' THEN NULL ELSE eta_date END,
             eta_window = CASE WHEN eta_source = 'carrier' THEN NULL ELSE eta_window END,
             eta_source = CASE WHEN eta_source = 'carrier' THEN NULL ELSE eta_source END,
             carrier_url = CASE WHEN carrier_url LIKE '%amazon.com%' THEN carrier_url ELSE NULL END
           WHERE id = ? AND user_id = ?`,
        )
        .bind(s.id, s.user_id),
    );
  }
  await db.batch(stmts);
}

export async function deleteShipment(db: D1Database, uid: Uid, id: string): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM events WHERE shipment_id = (SELECT id FROM shipments WHERE id = ? AND user_id = ?)").bind(id, uid),
    db.prepare("DELETE FROM notify_state WHERE user_id = ? AND key = ?").bind(uid, id),
    db.prepare("DELETE FROM shipments WHERE id = ? AND user_id = ?").bind(id, uid),
  ]);
}

/** Applies a carrier tracking result. Returns true when the status changed. */
export async function applyTracking(
  db: D1Database,
  s: Shipment,
  r: TrackingResult,
  nextPollAt: string | null,
): Promise<boolean> {
  const ts = now();
  // Two sources for one package (17TRACK and the carrier's page): an older copy than the one
  // saved doesn't replace it, it only counts as a poll.
  // To the minute: the carriers' pages leave the seconds out.
  const minute = (ts: string) => Math.floor(eventMs(ts, TZ) / 60_000);
  const newest = Math.max(...r.events.filter((e) => e.timestamp).map((e) => minute(e.timestamp)));
  const saved = s.last_event_at ? minute(s.last_event_at) : -Infinity;
  // Same newest scan, read differently: UPS's page says "Delayed" where 17TRACK says "in transit".
  // The carrier's own page wins, or the package flips at every check and notifies each time.
  // (A page's scan times have no zone; 17TRACK's always do.)
  const fromPage = (r.raw as { source?: string } | undefined)?.source === "web";
  const pageSaved = !!s.client_checked_at && !!s.last_event_at && !/(?:[zZ]|[+-]\d\d:?\d\d)$/.test(s.last_event_at);
  const secondhand = s.aggregator === "17track" && !fromPage && pageSaved && newest === saved && STAGE[r.status] <= STAGE[s.status];
  if (Number.isFinite(newest) && (newest < saved || secondhand)) {
    await db
      .prepare("UPDATE shipments SET last_polled_at = ?, last_poll_error = NULL, next_poll_at = ?, updated_at = ? WHERE id = ? AND user_id = ?")
      .bind(ts, nextPollAt, ts, s.id, s.user_id)
      .run();
    return false;
  }
  // A store's "delivered" email often beats the carrier's own scan: until the carrier says
  // delivered too (or reports a problem), its older "out for delivery" doesn't undo it.
  const held =
    (s.status === "delivered" && r.status !== "delivered" && r.status !== "exception") ||
    // Out for delivery stays that way for the rest of the day: a later "in transit" scan (back at the
    // facility, or a source running behind) reads to you as the package going backwards.
    (s.status === "out_for_delivery" && STAGE[r.status] < STAGE.out_for_delivery && r.status !== "exception" && outToday(s, r));
  const status = held ? s.status : r.status;
  const changed = status !== s.status || (r.etaDate ?? null) !== s.eta_date;
  const stmts = [
    db
      .prepare(
        `UPDATE shipments SET status = ?, status_text = ?, eta_date = COALESCE(?, eta_date),
           eta_window = COALESCE(?, CASE WHEN ? IS NOT NULL THEN NULL ELSE eta_window END),
           eta_source = CASE WHEN ? IS NOT NULL THEN 'carrier' ELSE eta_source END,
           delivered_at = ?, last_location = ?, last_event_at = ?, carrier_url = ?,
           last_polled_at = ?, last_poll_error = NULL, next_poll_at = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`,
      )
      .bind(
        status,
        held ? s.status_text : r.statusText || null,
        r.etaDate ?? null,
        r.etaWindow ?? null,
        r.etaDate ?? null,
        r.etaDate ?? null,
        held ? s.delivered_at : (r.deliveredAt ?? null),
        r.lastLocation ?? null,
        r.events[0]?.timestamp || null,
        r.url,
        ts,
        nextPollAt,
        ts,
        s.id,
        s.user_id,
      ),
    // A lookup returns the whole scan history, so it replaces the scans saved last time
    // (fixes old copies and re-read statuses). Scans taken from emails stay.
    ...(r.events.some((e) => e.timestamp)
      ? [db.prepare("DELETE FROM events WHERE shipment_id = ? AND source = 'carrier'").bind(s.id)]
      : []),
    ...r.events
      .filter((e) => e.timestamp)
      .map((e) =>
        db
          .prepare(
            `INSERT OR IGNORE INTO events (shipment_id, timestamp, status, description, location, carrier_code, source)
             VALUES (?,?,?,?,?,?, 'carrier')`,
          )
          .bind(s.id, e.timestamp, e.status, e.description, e.location ?? null, e.carrierCode ?? null),
      ),
  ];
  await db.batch(stmts);
  return changed;
}

export async function recordPollError(db: D1Database, s: Shipment, error: string, nextPollAt: string | null) {
  const ts = now();
  await db
    .prepare("UPDATE shipments SET last_poll_error = ?, last_polled_at = ?, next_poll_at = ?, updated_at = ? WHERE id = ? AND user_id = ?")
    .bind(error.slice(0, 500), ts, nextPollAt, ts, s.id, s.user_id)
    .run();
}

/** Moves packages delivered more than `days` ago to the Archive. Returns how many moved. */
export async function autoArchiveDelivered(db: D1Database, days: number): Promise<number> {
  const cutoff = new Date(Date.now() - days * 86400_000).toISOString();
  const ts = now();
  const res = await db
    .prepare(
      `UPDATE shipments SET archived_at = ?, next_poll_at = NULL, updated_at = ?
       WHERE /* all users */ archived_at IS NULL AND status = 'delivered'
         AND COALESCE(delivered_at, last_event_at, updated_at) < ?`,
    )
    .bind(ts, ts, cutoff)
    .run();
  return res.meta.changes ?? 0;
}

export async function dueShipments(db: D1Database, limit = 25): Promise<Shipment[]> {
  const { results } = await db
    .prepare(
      `SELECT * FROM shipments WHERE /* all users */ archived_at IS NULL AND next_poll_at IS NOT NULL AND next_poll_at <= ?
         AND user_id IN (SELECT id FROM users WHERE disabled_at IS NULL)
       ORDER BY next_poll_at LIMIT ?`,
    )
    .bind(now(), limit)
    .all<Shipment>();
  return results;
}

/** Adds an email-sourced status update to an existing shipment. */
export async function applyEmailUpdate(db: D1Database, s: Shipment, parsed: ParsedShipment, emailId: string) {
  const ts = now();
  // Never move a package back: an email (often hours old, like a daily digest) can't undo a later
  // scan. A problem can be reported at any point before delivery.
  const behind = !!parsed.status && parsed.status !== "exception" && STAGE[parsed.status] < STAGE[s.status];
  const p = behind ? { ...parsed, status: undefined, statusText: undefined } : parsed;
  const stmts = [
    db
      .prepare(
        `UPDATE shipments SET
           status = CASE WHEN ? IS NOT NULL AND status != 'delivered' THEN ? ELSE status END,
           status_text = COALESCE(?, status_text),
           eta_date = CASE WHEN ? IS NOT NULL AND (eta_source IS NULL OR eta_source != 'carrier') THEN ? ELSE eta_date END,
           eta_source = CASE WHEN ? IS NOT NULL AND (eta_source IS NULL OR eta_source != 'carrier') THEN 'email' ELSE eta_source END,
           title = CASE WHEN title = merchant OR title = tracking_number THEN COALESCE(?, title) ELSE title END,
           merchant = COALESCE(merchant, ?),
           order_number = COALESCE(order_number, ?),
           delivered_at = CASE WHEN ? = 'delivered' THEN COALESCE(delivered_at, ?) ELSE delivered_at END,
           source_email_id = COALESCE(source_email_id, ?),
           carrier_url = CASE WHEN ? IS NOT NULL AND (carrier_url IS NULL OR carrier_url LIKE '%amazon.com%') THEN ? ELSE carrier_url END,
           updated_at = ?
         WHERE id = ? AND user_id = ?`,
      )
      .bind(
        p.status ?? null,
        p.status ?? null,
        p.statusText ?? null,
        p.etaDate ?? null,
        p.etaDate ?? null,
        p.etaDate ?? null,
        p.title ?? null,
        p.merchant ?? null,
        p.orderNumber ?? null,
        p.status ?? null,
        ts,
        emailId,
        p.trackUrl ?? null,
        p.trackUrl ?? null,
        ts,
        s.id,
        s.user_id,
      ),
  ];
  // A history line only when the email says something: its own words, or a status that's news.
  if (p.status && (p.statusText || p.status !== s.status)) {
    stmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO events (shipment_id, timestamp, status, description, location, carrier_code, source)
           VALUES (?,?,?,?,NULL,?, 'email')`,
        )
        .bind(s.id, ts, p.status, p.statusText ?? STATUS_WORDS[p.status], emailId),
    );
  }
  await db.batch(stmts);
}

export interface EmailLog {
  id: string;
  envelopeFrom: string;
  fromHeader: string;
  subject: string;
  textBody: string;
  parseKind?: string;
  parseResult?: unknown;
  outcome: string;
  messageId?: string;
}

/** Already read this email (same Message-ID)? One that failed can be read again. */
export async function emailSeen(db: D1Database, uid: Uid, messageId: string): Promise<boolean> {
  return !!(await db.prepare("SELECT 1 FROM emails WHERE user_id = ? AND message_id = ? AND outcome != 'error' LIMIT 1").bind(uid, messageId).first());
}

export async function logEmail(db: D1Database, uid: Uid, e: EmailLog) {
  const row = db
    .prepare(
      `INSERT INTO emails (user_id, id, received_at, envelope_from, from_header, subject, text_body, parse_kind, parse_result, outcome, message_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .bind(
      uid,
      e.id,
      now(),
      e.envelopeFrom,
      e.fromHeader,
      e.subject,
      e.textBody.slice(0, 100_000),
      e.parseKind ?? null,
      e.parseResult === undefined ? null : JSON.stringify(e.parseResult),
      e.outcome,
      e.messageId ?? null,
    );
  // Read at last, or failed again: the earlier failure's line goes.
  await db.batch([
    ...(e.messageId ? [db.prepare("DELETE FROM emails WHERE user_id = ? AND message_id = ? AND outcome = 'error'").bind(uid, e.messageId)] : []),
    row,
  ]);
}

/** Active packages whose last carrier lookup or app read failed: the Debug screen's error list. */
export async function packagesWithErrors(db: D1Database, uid: Uid) {
  const { results } = await db
    .prepare(
      `SELECT id, title, carrier, tracking_number, last_poll_error, last_polled_at, client_error, client_checked_at
         FROM shipments
        WHERE user_id = ? AND archived_at IS NULL AND (last_poll_error IS NOT NULL OR client_error IS NOT NULL)
        ORDER BY julianday(COALESCE(last_polled_at, client_checked_at)) DESC`,
    )
    .bind(uid)
    .all();
  return results;
}

/**
 * Gmail's forwarding confirmation, while it still matters: the newest one from the last 7 days,
 * as long as no forwarded email has been read since (once one has, forwarding works).
 */
export async function pendingGmailConfirmation(db: D1Database, uid: Uid): Promise<{ code: string | null; link: string | null; received_at: string } | null> {
  const row = await db
    .prepare(
      `SELECT received_at, parse_result FROM emails
        WHERE user_id = ? AND outcome = 'verification' AND received_at > ?
          AND NOT EXISTS (SELECT 1 FROM emails later WHERE later.user_id = emails.user_id AND later.received_at > emails.received_at
                            AND later.outcome IN ('created', 'updated', 'ignored', 'duplicate'))
        ORDER BY received_at DESC LIMIT 1`,
    )
    .bind(uid, new Date(Date.now() - 7 * 86_400_000).toISOString())
    .first<{ received_at: string; parse_result: string | null }>();
  if (!row) return null;
  let v: { code?: string; link?: string } = {};
  try {
    v = (JSON.parse(row.parse_result ?? "{}") as { verification?: typeof v }).verification ?? {};
  } catch { /* an unreadable log entry: nothing to show */ }
  if (!v.code && !v.link) return null;
  return { code: v.code ?? null, link: v.link ?? null, received_at: row.received_at };
}

export async function recentEmails(db: D1Database, uid: Uid, limit = 50) {
  const { results } = await db
    .prepare(
      "SELECT id, received_at, envelope_from, from_header, subject, parse_kind, parse_result, outcome FROM emails WHERE user_id = ? ORDER BY received_at DESC LIMIT ?",
    )
    .bind(uid, limit)
    .all();
  return results;
}

// ---------------------------------------------------------------------------
// Native-app updates (Amazon order pages read on the device)

/**
 * Packages an app should check on Amazon: active Amazon orders with no carrier number yet.
 * `url` is the shipment's own tracking page when an email supplied one, else the order page
 * (which lists every shipment's "Track package" button).
 */
export async function amazonQueue(db: D1Database, uid: Uid) {
  const { results } = await db
    .prepare(
      `SELECT id, title, order_number, carrier_url, status, eta_date, client_checked_at, client_error
         FROM shipments
        WHERE user_id = ? AND archived_at IS NULL AND status != 'delivered' AND tracking_number IS NULL
          AND (merchant LIKE 'Amazon%' OR carrier_url LIKE '%amazon.com%')
        ORDER BY client_checked_at IS NOT NULL, client_checked_at`,
    )
    .bind(uid)
    .all<{ id: string; title: string; order_number: string | null; carrier_url: string | null; status: string; eta_date: string | null; client_checked_at: string | null; client_error: string | null }>();
  return results
    .map((r) => ({
      ...r,
      url: r.carrier_url && /amazon\.com/i.test(r.carrier_url)
        ? r.carrier_url
        : r.order_number && /^\d{3}-\d{7}-\d{7}$/.test(r.order_number)
          ? `https://www.amazon.com/your-orders/order-details?orderID=${r.order_number}`
          : null,
    }))
    .filter((r) => r.url);
}

/**
 * Merges an app's reading of a package's page. The app is the best source Inbound has for
 * Amazon-delivered packages, so its status and ETA win over email; a carrier's own ETA still wins
 * once there is one. A carrier number from the page hands the package to the normal poller.
 */
export async function applyClientUpdate(db: D1Database, s: Shipment, u: ClientUpdate): Promise<{ attached?: string; skipped?: string; merged?: string }> {
  const ts = now();
  if (u.error) {
    await db.prepare("UPDATE shipments SET client_checked_at = ?, client_error = ?, updated_at = ? WHERE id = ? AND user_id = ?").bind(ts, u.error, ts, s.id, s.user_id).run();
    return {};
  }
  const note: { attached?: string; skipped?: string; merged?: string } = {};
  let carrier: string | null = null, number: string | null = null;
  if (u.trackingNumber && !s.tracking_number) {
    const other = await findByTracking(db, s.user_id, u.trackingNumber);
    if (other && other.id !== s.id) {
      if (!canMerge(s, other)) {
        note.skipped = `${u.trackingNumber} is already tracked as "${other.title}"`;
      } else {
        // The carrier's email got here first: one package, two rows. Fold this one into it.
        await mergeInto(db, other, s);
        note.merged = other.id;
        return note;
      }
    } else { carrier = u.carrier ?? null; number = u.trackingNumber; note.attached = number; }
  }
  const latest = [...u.events].sort((a, b) => b.timestamp.localeCompare(a.timestamp))[0];
  const deliveredEvent = u.events.find((e) => e.status === "delivered")?.timestamp;
  const delivered = u.status === "delivered";
  // Item names replace Amazon's category titles, never a name you typed.
  const takeTitle = u.title && !s.title_locked && s.created_via !== "app" ? u.title : null;
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE shipments SET
           status = COALESCE(?, status),
           status_text = CASE WHEN ? IS NOT NULL THEN ? ELSE status_text END,
           eta_date = CASE WHEN ? IS NOT NULL AND COALESCE(eta_source, '') != 'carrier' THEN ? ELSE eta_date END,
           eta_window = CASE WHEN ? IS NOT NULL AND COALESCE(eta_source, '') != 'carrier' THEN ? ELSE eta_window END,
           eta_source = CASE WHEN ? IS NOT NULL AND COALESCE(eta_source, '') != 'carrier' THEN 'amazon' ELSE eta_source END,
           delivered_at = CASE WHEN ? THEN COALESCE(?, delivered_at, ?) ELSE delivered_at END,
           last_location = COALESCE(?, last_location),
           last_event_at = COALESCE(?, last_event_at),
           title = COALESCE(?, title),
           carrier = COALESCE(?, carrier),
           tracking_number = COALESCE(?, tracking_number),
           next_poll_at = CASE WHEN ? IS NOT NULL THEN ? ELSE next_poll_at END,
           carrier_url = CASE WHEN ? IS NOT NULL THEN NULL WHEN ? IS NOT NULL THEN ? ELSE carrier_url END,
           needs_review = CASE WHEN ? IS NOT NULL THEN 0 ELSE needs_review END,
           items = COALESCE(?, items),
           client_checked_at = ?, client_error = NULL, updated_at = ?
         WHERE id = ? AND user_id = ?`,
      )
      .bind(
        u.status ?? null,
        u.statusText ?? null, u.statusText ?? null,
        u.etaDate ?? null, u.etaDate ?? null,
        u.etaDate ?? null, u.etaWindow ?? null,
        u.etaDate ?? null,
        delivered ? 1 : 0, u.deliveredAt ?? null, deliveredEvent ?? ts,
        latest?.location ?? null,
        latest?.timestamp ?? null,
        takeTitle,
        carrier,
        number,
        number, ts,
        // A carrier number switches "View on" to the carrier's site; otherwise keep the Amazon page.
        number, u.trackUrl ?? null, u.trackUrl ?? null,
        takeTitle,
        u.items?.length ? JSON.stringify(u.items) : null,
        ts, ts,
        s.id, s.user_id,
      ),
    ...u.events.map((e) =>
      db
        .prepare(
          `INSERT OR IGNORE INTO events (shipment_id, timestamp, status, description, location, carrier_code, source)
           VALUES (?,?,?,?,?,NULL,?)`,
        )
        .bind(s.id, e.timestamp, e.status, e.description, e.location, u.source),
    ),
  ];
  await db.batch(stmts);
  return note;
}

/**
 * Whether a carrier number read from this package's store page proves it's the same box as the
 * package already tracking that number. Only a one-box page counts (Amazon's progress tracker, one
 * shipment and package index): an order page can list several boxes, and the number read might be
 * another one's. And not a long-finished package: USPS reuses numbers after a while.
 */
export function canMerge(s: Pick<Shipment, "carrier_url" | "tracking_number">, other: Pick<Shipment, "archived_at" | "created_at" | "direction">): boolean {
  if (s.tracking_number) return false;
  if (!s.carrier_url || !/progress-tracker/i.test(s.carrier_url) || !/[?&]shipmentId=/i.test(s.carrier_url)) return false;
  if (other.direction !== "inbound" || other.archived_at) return false;
  return Date.now() - Date.parse(other.created_at) < 60 * 86_400_000;
}

/**
 * Folds `dup` (a store's record of a box) into `keep` (the carrier's record of the same box) and
 * deletes `dup`. The carrier row stays, so polling, status and the carrier's ETA carry on. From the
 * store row it takes what the carrier doesn't know: the item name (unless the kept name was typed),
 * the store, order number and items, and its history lines. A name you typed on either one wins.
 */
export async function mergeInto(db: D1Database, keep: Shipment, dup: Shipment): Promise<void> {
  if (keep.user_id !== dup.user_id) throw new Error("mergeInto: two people's packages");
  const uid = keep.user_id;
  const ts = now();
  // A typed name wins. Otherwise, once either side knows what's in the box, name it after that:
  // the other row's title may be Amazon's category ("Industrial & Scientific") or just a number.
  const items = keep.items ?? dup.items;
  let fromItems: string | undefined;
  try { fromItems = items ? titleFromItems(JSON.parse(items) as ClientItem[]) : undefined; } catch {}
  const title = keep.title_locked ? keep.title : dup.title_locked ? dup.title : (fromItems ?? dup.title);
  await db.batch([
    db
      .prepare(
        `UPDATE shipments SET
           title = ?, title_locked = ?,
           merchant = COALESCE(?, merchant),
           order_number = COALESCE(order_number, ?),
           items = COALESCE(items, ?),
           category = COALESCE(category, ?),
           counterparty = COALESCE(counterparty, ?),
           eta_date = COALESCE(eta_date, ?),
           eta_source = CASE WHEN eta_date IS NULL THEN ? ELSE eta_source END,
           source_email_id = COALESCE(?, source_email_id),
           needs_review = 0,
           created_at = MIN(created_at, ?),
           updated_at = ?
         WHERE id = ? AND user_id = ?`,
      )
      .bind(
        title, keep.title_locked || dup.title_locked ? 1 : 0,
        dup.merchant, dup.order_number, dup.items, dup.category, dup.counterparty,
        dup.eta_date, dup.eta_source,
        // The store's email names the item and the order; the carrier's only the number.
        dup.source_email_id,
        dup.created_at, ts, keep.id, uid,
      ),
    db.prepare("UPDATE OR IGNORE events SET shipment_id = ? WHERE shipment_id = ?").bind(keep.id, dup.id),
    db.prepare("UPDATE shipments SET linked_shipment_id = ? WHERE user_id = ? AND linked_shipment_id = ?").bind(keep.id, uid, dup.id),
    db.prepare("DELETE FROM events WHERE shipment_id = ?").bind(dup.id),
    db.prepare("DELETE FROM notify_state WHERE user_id = ? AND key = ?").bind(uid, dup.id),
    db.prepare("DELETE FROM shipments WHERE id = ? AND user_id = ?").bind(dup.id, uid),
  ]);
}

export async function setClientState(db: D1Database, uid: Uid, key: string, value: string, detail: string | null) {
  await db
    .prepare(
      `INSERT INTO client_state (user_id, key, value, detail, updated_at) VALUES (?,?,?,?,?)
       ON CONFLICT (user_id, key) DO UPDATE SET value = excluded.value, detail = excluded.detail, updated_at = excluded.updated_at`,
    )
    .bind(uid, key, value, detail, now())
    .run();
}

/** A tracking service is working again: only writes when it had been flagged. */
export async function clearServiceProblem(db: D1Database, uid: Uid, key: string) {
  await db.prepare("UPDATE client_state SET value = 'ok', detail = NULL, updated_at = ? WHERE user_id = ? AND key = ? AND value != 'ok'").bind(now(), uid, key).run();
}

export async function getClientState(db: D1Database, uid: Uid, key: string) {
  return db.prepare("SELECT value, detail, updated_at FROM client_state WHERE user_id = ? AND key = ?").bind(uid, key).first<{ value: string; detail: string | null; updated_at: string }>();
}

/** Tracking services that have stopped working for this person (keys refused, 17TRACK out of credits, apps not reading). */
export async function serviceProblems(db: D1Database, uid: Uid) {
  const { results } = await db
    .prepare("SELECT key, value, detail FROM client_state WHERE user_id = ? AND value != 'ok' AND (key LIKE 'key:%' OR key IN ('17track', 'apps'))")
    .bind(uid)
    .all<{ key: string; value: string; detail: string | null }>();
  return results;
}

/** When the Gmail script last sent this person an email. */
export async function lastEmailFrom(db: D1Database, uid: Uid, envelopeFrom: string): Promise<string | null> {
  const row = await db.prepare("SELECT MAX(received_at) AS at FROM emails WHERE user_id = ? AND envelope_from = ?").bind(uid, envelopeFrom).first<{ at: string | null }>();
  return row?.at ?? null;
}

/** Notes what a Claude call cost. */
export async function recordAiUsage(db: D1Database, uid: Uid, purpose: string, u: ClaudeUsage): Promise<void> {
  await db
    .prepare(
      "INSERT INTO ai_usage (user_id, model, purpose, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(uid, u.model, purpose, u.inputTokens, u.outputTokens, u.cacheReadTokens, u.cacheWriteTokens, u.costUsd)
    .run();
}

/** Claude spend for the Debug screen: today, the last 7 days, this month and all time (UTC days), with call counts. */
export async function aiSpend(db: D1Database, uid: Uid, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  const week = new Date(now.getTime() - 6 * 86_400_000).toISOString().slice(0, 10);
  const month = day.slice(0, 7) + "-01";
  return db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN at >= ?1 THEN cost_usd END), 0) AS today_usd,
         COUNT(CASE WHEN at >= ?1 THEN 1 END) AS today_calls,
         COALESCE(SUM(CASE WHEN at >= ?2 THEN cost_usd END), 0) AS week_usd,
         COUNT(CASE WHEN at >= ?2 THEN 1 END) AS week_calls,
         COALESCE(SUM(CASE WHEN at >= ?3 THEN cost_usd END), 0) AS month_usd,
         COUNT(CASE WHEN at >= ?3 THEN 1 END) AS month_calls,
         COALESCE(SUM(cost_usd), 0) AS total_usd,
         COUNT(*) AS total_calls,
         COALESCE(SUM(input_tokens + cache_read_tokens + cache_write_tokens), 0) AS input_tokens,
         COALESCE(SUM(output_tokens), 0) AS output_tokens,
         MIN(at) AS since
       FROM ai_usage WHERE user_id = ?4`,
    )
    .bind(day, week, month, uid)
    .first();
}

/** Everyone on the server who isn't disabled, owner first. */
export async function activeUsers(db: D1Database): Promise<Uid[]> {
  const { results } = await db.prepare("SELECT id FROM users WHERE disabled_at IS NULL ORDER BY id").all<{ id: number }>();
  return results.map((r) => asUid(r.id));
}

/** Whether this person can use the server: they exist and aren't disabled. */
export async function isActiveUser(db: D1Database, uid: Uid): Promise<boolean> {
  return !!(await db.prepare("SELECT 1 FROM users WHERE id = ? AND disabled_at IS NULL").bind(uid).first());
}
