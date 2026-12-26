// USPS Tracking API v3r2 — https://developers.usps.com/trackingv3r2
// Auth: OAuth2 client credentials (JSON body). Web Tools was retired 2026-01-25.
import { TokenCache, joinLocation, readJson } from "./http.ts";
import { saysDelivered, saysDeliveryFailed } from "./wording.ts";
import {
  CarrierError,
  type CarrierAdapter,
  type CarrierCredentials,
  type ShipmentStatus,
  type TrackingEvent,
  type TrackingResult,
} from "./types.ts";

const HOSTS = { prod: "https://apis.usps.com", sandbox: "https://apis-tem.usps.com" };

/** A USPS status phrase (API event type or tracking-page text) as an Inbound status. */
export function mapText(text?: string): ShipmentStatus {
  const t = (text ?? "").toLowerCase();
  if (!t) return "unknown";
  if (t.includes("out for delivery")) return "out_for_delivery";
  if (saysDelivered(t)) return "delivered";
  if (saysDeliveryFailed(t)) return "exception";
  if (t.includes("pre-shipment") || t.includes("label created") || t.includes("shipping label") || t.includes("awaiting item"))
    return "label_created";
  if (t.includes("alert") || t.includes("return to sender") || t.includes("undeliverable") ||
      t.includes("notice left") || t.includes("held") || t.includes("attempt") || t.includes("available for pickup") ||
      t.includes("no access") || t.includes("insufficient address"))
    return "exception";
  return "in_transit";
}

export const uspsTrackUrl = (n: string) => `https://tools.usps.com/tracking/${encodeURIComponent(n)}`;

export class UspsAdapter implements CarrierAdapter {
  readonly id = "usps" as const;
  private readonly host: string;
  private readonly tokens: TokenCache;

  constructor(creds: CarrierCredentials) {
    this.host = creds.sandbox ? HOSTS.sandbox : HOSTS.prod;
    this.tokens = new TokenCache(async () => {
      const res = await fetch(`${this.host}/oauth2/v3/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          grant_type: "client_credentials",
          client_id: creds.clientId,
          client_secret: creds.clientSecret,
        }),
      });
      const body = await readJson("usps", res, "OAuth token");
      return { token: body.access_token, expiresIn: Number(body.expires_in ?? 3600) };
    });
  }

  /** Fetches a token: proves the credentials work without tracking anything. */
  async verify(): Promise<void> {
    await this.tokens.get();
  }

  async track(trackingNumber: string): Promise<TrackingResult> {
    const token = await this.tokens.get();
    // v3r2 (batch POST). New apps get invalid_oauth_scope on the older GET /tracking/v3.
    const res = await fetch(`${this.host}/tracking/v3r2/tracking`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify([{ trackingNumber }]),
    });
    const body = await readJson("usps", res, "Track");
    // Batch response: take this number's entry; tolerate a bare object too.
    const raw = Array.isArray(body)
      ? (body.find((r: any) => r?.trackingNumber === trackingNumber) ?? body[0])
      : body;
    if (raw?.error) {
      throw new CarrierError("usps", `${raw.error.code}: ${raw.error.message}`, res.status, raw);
    }

    const events: TrackingEvent[] = (raw?.trackingEvents ?? []).map((e: any) => ({
      timestamp: e.eventTimestamp ?? "",
      status: mapText(e.eventType),
      description: e.eventType ?? "",
      location: joinLocation(e.eventCity, e.eventState, e.eventCountry || undefined),
      carrierCode: e.eventCode,
    }));

    const status = raw?.statusCategory ? mapText(raw.statusCategory) : events[0]?.status ?? "unknown";
    const eta: string | undefined =
      raw?.expectedDeliveryTimeStamp ?? raw?.expectedDeliveryDate ?? raw?.predictedDeliveryDate;

    return {
      carrier: "usps",
      trackingNumber,
      status,
      statusText: raw?.statusSummary ?? raw?.status ?? events[0]?.description ?? "",
      etaDate: eta?.slice(0, 10),
      deliveredAt: status === "delivered" ? events[0]?.timestamp : undefined,
      lastLocation: events.find((e) => e.location)?.location,
      events,
      url: uspsTrackUrl(trackingNumber),
      raw,
    };
  }
}
