// Poll cadence. Pure, so Node tests can import it without Worker types.
import type { ShipmentStatus } from "../carriers/types.ts";

const MIN = 60_000;
export const HOUR = 60 * MIN;

/** When to poll next, given the latest status. Null stops polling. */
export function nextPollDelay(status: ShipmentStatus, etaDate: string | null, createdAt: string, now = Date.now()): number | null {
  if (status === "delivered") return null;
  if (now - Date.parse(createdAt) > 45 * 24 * HOUR) return null; // give up after 45 days
  if (status === "out_for_delivery") return 20 * MIN;
  if (status === "exception") return 2 * HOUR;
  if (status === "label_created" || status === "unknown") return 6 * HOUR;
  if (etaDate) {
    const daysOut = (Date.parse(`${etaDate}T23:59:59Z`) - now) / (24 * HOUR);
    if (daysOut <= 1) return HOUR;
  }
  return 3 * HOUR;
}

/**
 * Whether an app should read this package's carrier page now. Same cadence as the API poller,
 * but never more often than every 45 minutes: these are real page loads on someone's device.
 */
export function webCheckDue(
  s: { status: ShipmentStatus; eta_date: string | null; created_at: string; client_checked_at: string | null },
  now = Date.now(),
): boolean {
  const delay = nextPollDelay(s.status, s.eta_date, s.created_at, now);
  if (delay === null) return false;
  if (!s.client_checked_at) return true;
  return now - Date.parse(s.client_checked_at) >= Math.max(delay, 45 * MIN);
}
