// A package waiting at a pickup point (UPS Access Point, FedEx location, post office, locker).
// Carriers file it under delivered, in transit or a problem, depending on the carrier and the
// wording. Inbound shows it one way: delivered, or ready for pickup, as the setting says. Never late.
import type { TrackingEvent, TrackingResult } from "./types.ts";

/** Waiting for you to collect it. Not "Picked up" alone: that's the carrier collecting from the shipper. */
const WAITING = new RegExp(
  [
    String.raw`available for (customer )?pick ?up`,
    String.raw`ready (for|to be) (customer )?pick(ed)? ?up`,
    String.raw`awaiting (customer )?pick ?up`,
    String.raw`delivered to (an? |the )?(ups |fedex )?(access point|pickup (point|location)|parcel ?locker|locker)`,
    String.raw`access point\W*possession`,
    String.raw`held (at|for) (the )?(ups |fedex )?(access point|location|post office|retail|customer pick ?up|pick ?up)`,
    // Only the whole phrase: "Arrived at FedEx location" is FedEx's ordinary hub scan.
    String.raw`^(at|in) (a |the )?(fedex|ups) (location|office|store|retail)( for pick ?up)?$`,
    String.raw`(at|in) (a |the )?(pickup point|parcel locker|post office box lobby|locker)`,
  ].join("|"),
  "i",
);

/** It was waiting, and now it's been collected. */
const COLLECTED = /picked up by (the )?(customer|recipient|consignee)|customer picked up|collected by (the )?(customer|recipient)|picked up at (the )?(access point|post office|fedex|ups)/i;

/** A heads-up about where it's going ("will be delivered to your Access Point"), not news that it's there. */
export const NOTICE = /\bwill be (delivered|available|held)\b|\bcan be picked up\b.*\bonce\b/i;

export const isWaiting = (text: string | undefined | null) => !!text && !NOTICE.test(text) && WAITING.test(text);
export const isCollected = (text: string | undefined | null) => !!text && COLLECTED.test(text);

/** The setting, as saved ("0" turns it off). Unset counts a pickup as delivered. */
export const pickupIsDelivered = (v: string | undefined | null) => !v || !/^(0|false|off|no)$/i.test(v.trim());

/**
 * Re-reads a result whose newest scan says the package is waiting at a pickup point:
 * delivered (when the setting says it counts) or ready_for_pickup. Anything else is unchanged.
 */
export function applyPickup(r: TrackingResult, countsAsDelivered: boolean): TrackingResult {
  const events = r.events.filter((e) => e.timestamp);
  const newest = events[0];
  if (newest && isCollected(newest.description)) {
    return { ...r, status: "delivered", statusText: "Picked up", etaDate: undefined, deliveredAt: r.deliveredAt ?? newest.timestamp };
  }
  const waitingNow = newest ? isWaiting(newest.description) : isWaiting(r.statusText);
  if (!waitingNow) return r;
  // When it got there: the first scan of the newest run of pickup scans.
  let since: TrackingEvent | undefined;
  for (const e of events) {
    if (!isWaiting(e.description)) break;
    since = e;
  }
  const where = since?.location ?? newest?.location ?? r.lastLocation;
  return {
    ...r,
    status: countsAsDelivered ? "delivered" : "ready_for_pickup",
    statusText: "Ready for pickup",
    etaDate: undefined,
    etaWindow: undefined,
    deliveredAt: countsAsDelivered ? (since?.timestamp ?? r.deliveredAt ?? newest?.timestamp) : undefined,
    lastLocation: where,
    events: r.events.map((e) => (isWaiting(e.description) && e.status !== "delivered" ? { ...e, status: countsAsDelivered ? "delivered" : "ready_for_pickup" } : e)),
  };
}
