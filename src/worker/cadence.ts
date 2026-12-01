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
