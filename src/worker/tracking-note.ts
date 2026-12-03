// How a package is being tracked, in one line for the detail screens, plus a warning when the
// tracking has stalled and what to do about it. Pure, so the Node tests can import it.

const HOUR = 3_600_000;

const NAMES: Record<string, string> = { ups: "UPS", fedex: "FedEx", usps: "USPS" };
const SITES: Record<string, string> = { ups: "ups.com", fedex: "fedex.com", usps: "usps.com" };

export interface TrackingNote {
  /** "Updated by FedEx", "Read from usps.com by the Inbound app". */
  text: string;
  /** When that last happened; the screens add "3 hours ago". */
  at: string | null;
  /** Something's off and here's what helps. */
  warn?: string;
}

export interface NoteInput {
  carrier: string | null;
  carrier_name: string | null;
  tracking_number: string | null;
  status: string;
  aggregator: string | null;
  last_polled_at: string | null;
  last_poll_error: string | null;
  client_checked_at: string | null;
  client_error: string | null;
  carrier_url: string | null;
  archived_at: string | null;
  created_at: string;
}

/** How long a package handed to the apps can go unread before it's worth saying so. */
export const APPS_STALE_MS = 12 * HOUR;

export function trackingNote(s: NoteInput, now = Date.now()): TrackingNote | null {
  if (s.status === "delivered" || s.archived_at) return null;
  const name = s.carrier ? NAMES[s.carrier] ?? s.carrier.toUpperCase() : s.carrier_name;

  if (!s.tracking_number) {
    if (/amazon\./i.test(s.carrier_url ?? "")) return { text: "Updated from Amazon emails and the Inbound app's Amazon check", at: s.client_checked_at };
    return { text: "No tracking number yet. Updated from emails.", at: null };
  }
  if (!s.carrier) return { text: name ? `Updated from emails only (Inbound can't track ${name})` : "Updated from emails only", at: null };

  if (s.aggregator === "web") {
    const site = SITES[s.carrier] ?? `${name}'s website`;
    if (s.client_error === "challenge") return { text: `${site} showed a robot check. The Inbound app will try again later.`, at: s.client_checked_at };
    const age = s.client_checked_at ? now - Date.parse(s.client_checked_at) : now - Date.parse(s.created_at);
    const warn = age > APPS_STALE_MS ? "Open Inbound on your iPhone or Mac to update it." : undefined;
    if (!s.client_checked_at) return { text: `Waiting for the Inbound app to read ${site}`, at: null, warn };
    return { text: `Read from ${site} by the Inbound app`, at: s.client_checked_at, warn };
  }

  if (s.aggregator === "17track") {
    if (s.last_poll_error && !/no data yet/i.test(s.last_poll_error)) return { text: "Tracked through 17TRACK", at: s.last_polled_at, warn: s.last_poll_error };
    return { text: "Updated by 17TRACK", at: s.last_polled_at };
  }

  const e = s.last_poll_error;
  if (e && /credentials not configured/i.test(e))
    return { text: "Updated from emails only", at: null, warn: `Add a ${name} or 17TRACK key in Settings for live tracking.` };
  if (e && /HTTP 40[13]|not authorized/i.test(e)) return { text: `Updated from emails only`, at: s.last_polled_at, warn: `${name} turned down the key in Settings.` };
  if (e) return { text: `Tracked by ${name}`, at: s.last_polled_at, warn: e };
  return { text: `Updated by ${name}`, at: s.last_polled_at };
}
