// Scheduled carrier polling with an adaptive cadence. Direct carrier APIs first;
// 17TRACK only for numbers we can't track directly (its free quota is small).
import { CarrierError, createAdapter, type CarrierEnv, type CarrierId, type ShipmentStatus, type TrackingResult } from "../carriers/index.ts";
import {
  CARRIER_NOT_REGISTRABLE,
  DAILY_LIMIT,
  QUOTA_EXHAUSTED,
  SeventeenTrackError,
  seventeenTrackFrom,
  type SeventeenTrack,
} from "../carriers/seventeentrack.ts";
import { HOUR, nextPollDelay } from "./cadence.ts";
import { applyTracking, clearServiceProblem, dueShipments, handToApps, recordPollError, setAggregator, setClientState, stopPolling, type Shipment, type Uid } from "./db.ts";
import { WEB_CARRIERS } from "../carriers/web-read.ts";
import { applyPickup, pickupIsDelivered } from "../carriers/pickup.ts";

/** A package at a pickup point, read the way the setting says. */
export function pickupRule(env: CarrierEnv, r: TrackingResult): TrackingResult {
  return applyPickup(r, pickupIsDelivered((env as { PICKUP_IS_DELIVERED?: string }).PICKUP_IS_DELIVERED));
}

function at(delay: number | null): string | null {
  return delay === null ? null : new Date(Date.now() + delay).toISOString();
}

export interface PollOutcome {
  id: string;
  title: string;
  ok: boolean;
  changed?: boolean;
  status?: ShipmentStatus;
  via?: "carrier" | "17track";
  error?: string;
}

/**
 * Worth a 17TRACK credit: still moving and recent. Not USPS: since its 2026 tracking
 * access controls, 17TRACK rejects USPS registrations ("policy restrictions of the carrier").
 */
function worthFallback(s: Shipment): boolean {
  if (s.status === "delivered" || s.carrier === "usps") return false;
  return Date.now() - Date.parse(s.created_at) < 30 * 24 * HOUR;
}

async function viaSeventeen(
  db: D1Database,
  env: CarrierEnv,
  agg: SeventeenTrack,
  s: Shipment & { carrier: CarrierId; tracking_number: string },
  why: string,
): Promise<PollOutcome> {
  const base = { id: s.id, title: s.title, via: "17track" as const };
  try {
    if (s.aggregator !== "17track") {
      await agg.register(s.carrier, s.tracking_number);
      await setAggregator(db, s, "17track");
    }
    const found = await agg.track(s.carrier, s.tracking_number);
    if (!found) {
      // Registered; 17TRACK fetches from the carrier in the background.
      await recordPollError(db, s, `17TRACK: no data yet (${why})`, at(HOUR));
      return { ...base, ok: false, error: "17TRACK: no data yet" };
    }
    const r = pickupRule(env, found);
    const changed = await applyTracking(db, s, r, at(nextPollDelay(r.status, r.etaDate ?? s.eta_date, s.created_at)));
    await clearServiceProblem(db, s.user_id, "17track");
    return { ...base, ok: true, changed, status: r.status };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const code = err instanceof SeventeenTrackError ? err.code : undefined;
    // Registered, but the carrier has nothing yet (a label not scanned, or 17TRACK still fetching).
    if (/no tracking information/i.test(msg)) {
      await recordPollError(db, s, `17TRACK: no data yet (${why})`, at(HOUR));
      return { ...base, ok: false, error: "17TRACK: no data yet" };
    }
    const stuck = code === QUOTA_EXHAUSTED || code === DAILY_LIMIT || code === CARRIER_NOT_REGISTRABLE;
    // Worth telling you about once: the apps are now doing 17TRACK's job.
    if (code === QUOTA_EXHAUSTED) await setClientState(db, s.user_id, "17track", "out_of_credits", null);
    // 17TRACK can't take it (out of credits, or the carrier won't let it): the apps read the carrier's site.
    if (stuck && WEB_CARRIERS.includes(s.carrier)) {
      await handToApps(db, s);
      return { ...base, ok: false, error: "checked by the Inbound app" };
    }
    const retry = stuck ? 24 * HOUR : 2 * HOUR;
    await recordPollError(db, s, `${why}; ${msg}`, at(retry));
    return { ...base, ok: false, error: msg };
  }
}

export interface PollOptions {
  /** False keeps the lookup to free carrier APIs (no 17TRACK credit). */
  allowFallback?: boolean;
  /** Returns a reason to discard a carrier result instead of applying it. */
  reject?: (r: TrackingResult) => string | null;
}

export async function pollOne(db: D1Database, env: CarrierEnv, s: Shipment, opts: PollOptions = {}): Promise<PollOutcome> {
  if (!s.carrier || !s.tracking_number) {
    await recordPollError(db, s, "no carrier or tracking number", null);
    return { id: s.id, title: s.title, ok: false, error: "no carrier or tracking number" };
  }
  const t = s as Shipment & { carrier: CarrierId; tracking_number: string };
  // Last resort, after the carrier's API and 17TRACK: the apps read the carrier's website.
  const toApps = opts.allowFallback !== false && WEB_CARRIERS.includes(s.carrier as CarrierId);
  const adapter = createAdapter(s.carrier, env);
  // Already with the apps. Keys entered since then get a try; otherwise leave it to them.
  if (s.aggregator === "web" && !adapter) {
    await stopPolling(db, s);
    return { id: s.id, title: s.title, ok: false, error: "checked by the Inbound app" };
  }
  const agg = opts.allowFallback === false ? undefined : seventeenTrackFrom(env);
  if (agg && s.aggregator === "17track") return viaSeventeen(db, env, agg, t, "registered");

  if (!adapter) {
    const error = `${s.carrier.toUpperCase()} API credentials not configured`;
    if (agg && worthFallback(s)) return viaSeventeen(db, env, agg, t, error);
    if (toApps) {
      await handToApps(db, s);
      return { id: s.id, title: s.title, ok: false, error: "checked by the Inbound app" };
    }
    // Check again daily (e.g. UPS awaiting approval).
    await recordPollError(db, s, error, at(24 * HOUR));
    return { id: s.id, title: s.title, ok: false, error };
  }
  try {
    const r = pickupRule(env, await adapter.track(s.tracking_number));
    const why = opts.reject?.(r);
    if (why) {
      await recordPollError(db, s, why, null);
      return { id: s.id, title: s.title, ok: false, error: why, via: "carrier" };
    }
    const changed = await applyTracking(db, s, r, at(nextPollDelay(r.status, r.etaDate ?? s.eta_date, s.created_at)));
    if (s.aggregator === "web") await setAggregator(db, s, null);
    await clearServiceProblem(db, s.user_id, `key:${s.carrier}`);
    return { id: s.id, title: s.title, ok: true, changed, status: r.status, via: "carrier" };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const status = err instanceof CarrierError ? err.httpStatus : undefined;
    // Keys that used to work and now don't (expired, revoked). Not USPS: its free API refuses
    // other people's labels with a 403 by design, so that's expected, not news.
    if ((status === 401 || status === 403) && s.carrier !== "usps") await setClientState(db, s.user_id, `key:${s.carrier}`, "rejected", msg.slice(0, 300));
    // Access denied (USPS Tracking Access Controls) won't fix itself: use the fallback.
    // A 404 usually just means "not in the carrier's system yet", so it doesn't spend a credit.
    if ((status === 401 || status === 403) && agg && worthFallback(s)) return viaSeventeen(db, env, agg, t, msg);
    if ((status === 401 || status === 403) && toApps) {
      await handToApps(db, s);
      return { id: s.id, title: s.title, ok: false, error: "checked by the Inbound app", via: "carrier" };
    }
    const retry = status === 401 || status === 403 ? 24 * HOUR : status === 404 ? 6 * HOUR : HOUR;
    await recordPollError(db, s, msg, at(retry));
    return { id: s.id, title: s.title, ok: false, error: msg, via: "carrier" };
  }
}

/**
 * An imported row's one lookup, the first time it's opened. Free carrier APIs only,
 * and it isn't left scheduled unless the package is genuinely still moving.
 */
export async function lookupImportedOnce(db: D1Database, env: CarrierEnv, s: Shipment): Promise<PollOutcome | null> {
  if (s.created_via !== "import" || s.last_polled_at || !s.carrier || !s.tracking_number) return null;
  // Carriers reuse numbers after a year or two; data from well after the import's
  // own dates belongs to someone else's package and must not overwrite history.
  const era = Date.parse(s.delivered_at ?? s.created_at) + 60 * 24 * HOUR;
  const reject = (r: TrackingResult) => {
    const newest = r.events.map((e) => Date.parse(e.timestamp)).filter((t) => !Number.isNaN(t)).sort((a, b) => b - a)[0];
    if (newest !== undefined ? newest > era : s.status === "delivered" && r.status !== "delivered")
      return "Carrier returned a newer package under this number (numbers get reused); kept the imported history.";
    return null;
  };
  const out = await pollOne(db, env, s, { allowFallback: false, reject });
  const stale = Date.now() - Date.parse(s.created_at) > 45 * 24 * HOUR;
  if (s.archived_at || stale || out.status === "delivered" || s.status === "delivered" || !out.ok) {
    await stopPolling(db, s);
  }
  return out;
}

/** Everyone's due packages, each looked up with its owner's keys and settings. */
export async function pollDue(db: D1Database, envFor: (uid: Uid) => Promise<CarrierEnv>): Promise<PollOutcome[]> {
  const due = await dueShipments(db);
  const out: PollOutcome[] = [];
  const envs = new Map<Uid, CarrierEnv>();
  // Sequential keeps us inside carrier and 17TRACK (3 req/s) rate limits; volumes are tiny.
  for (const s of due) {
    let env = envs.get(s.user_id);
    if (!env) envs.set(s.user_id, (env = await envFor(s.user_id)));
    out.push(await pollOne(db, env, s));
  }
  return out;
}
