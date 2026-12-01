// Scheduled carrier polling with an adaptive cadence.
import { CarrierError, createAdapter, type CarrierEnv, type ShipmentStatus } from "../carriers/index.ts";
import { HOUR, nextPollDelay } from "./cadence.ts";
import { applyTracking, dueShipments, recordPollError, type Shipment } from "./db.ts";

function at(delay: number | null): string | null {
  return delay === null ? null : new Date(Date.now() + delay).toISOString();
}

export interface PollOutcome {
  id: string;
  title: string;
  ok: boolean;
  changed?: boolean;
  status?: ShipmentStatus;
  error?: string;
}

export async function pollOne(db: D1Database, env: CarrierEnv, s: Shipment): Promise<PollOutcome> {
  if (!s.carrier || !s.tracking_number) {
    await recordPollError(db, s.id, "no carrier or tracking number", null);
    return { id: s.id, title: s.title, ok: false, error: "no carrier or tracking number" };
  }
  const adapter = createAdapter(s.carrier, env);
  if (!adapter) {
    // Not configured yet (e.g. UPS awaiting approval). Check again daily.
    const error = `${s.carrier.toUpperCase()} API credentials not configured`;
    await recordPollError(db, s.id, error, at(24 * HOUR));
    return { id: s.id, title: s.title, ok: false, error };
  }
  try {
    const r = await adapter.track(s.tracking_number);
    const changed = await applyTracking(db, s, r, at(nextPollDelay(r.status, r.etaDate ?? s.eta_date, s.created_at)));
    return { id: s.id, title: s.title, ok: true, changed, status: r.status };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // Access denied (e.g. USPS Tracking Access Controls) won't fix itself soon.
    const status = err instanceof CarrierError ? err.httpStatus : undefined;
    const retry = status === 401 || status === 403 ? 24 * HOUR : status === 404 ? 6 * HOUR : HOUR;
    await recordPollError(db, s.id, msg, at(retry));
    return { id: s.id, title: s.title, ok: false, error: msg };
  }
}

export async function pollDue(db: D1Database, env: CarrierEnv): Promise<PollOutcome[]> {
  const due = await dueShipments(db);
  const out: PollOutcome[] = [];
  // Sequential keeps us well inside carrier rate limits; volumes are tiny.
  for (const s of due) out.push(await pollOne(db, env, s));
  return out;
}
