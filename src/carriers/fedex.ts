// FedEx Track API v1 — https://developer.fedex.com/api/en-us/catalog/track/docs.html
// Auth: OAuth2 client credentials (form body). Track must be its own project.
import { TokenCache, joinLocation, readJson } from "./http.ts";
import {
  CarrierError,
  type CarrierAdapter,
  type CarrierCredentials,
  type ShipmentStatus,
  type TrackingEvent,
  type TrackingResult,
} from "./types.ts";

const HOSTS = { prod: "https://apis.fedex.com", sandbox: "https://apis-sandbox.fedex.com" };

// FedEx derivedStatusCode / code values.
function mapCode(code?: string): ShipmentStatus {
  switch (code) {
    case "OC": // order created / label
    case "IN": // initiated
      return "label_created";
    case "PU":
    case "IT":
    case "AR":
    case "DP":
    case "AF":
    case "OW":
    case "CC":
    case "FD":
    case "HL":
    case "DF": // "Delivery updated" (ETA changed)
      return "in_transit";
    case "OD":
      return "out_for_delivery";
    case "DL":
      return "delivered";
    case "DE":
    case "SE":
    case "CA":
    case "RS":
    case "DY":
    case "DD":
      return "exception";
  }
  return "unknown";
}

function loc(l: any): string | undefined {
  return joinLocation(l?.city, l?.stateOrProvinceCode, l?.countryCode);
}

export class FedexAdapter implements CarrierAdapter {
  readonly id = "fedex" as const;
  private readonly host: string;
  private readonly tokens: TokenCache;

  constructor(creds: CarrierCredentials) {
    this.host = creds.sandbox ? HOSTS.sandbox : HOSTS.prod;
    this.tokens = new TokenCache(async () => {
      const res = await fetch(`${this.host}/oauth/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "client_credentials",
          client_id: creds.clientId,
          client_secret: creds.clientSecret,
        }),
      });
      const body = await readJson("fedex", res, "OAuth token");
      return { token: body.access_token, expiresIn: Number(body.expires_in ?? 3600) };
    });
  }

  /** Fetches a token: proves the credentials work without tracking anything. */
  async verify(): Promise<void> {
    await this.tokens.get();
  }

  async track(trackingNumber: string): Promise<TrackingResult> {
    const token = await this.tokens.get();
    const res = await fetch(`${this.host}/track/v1/trackingnumbers`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "X-locale": "en_US",
      },
      body: JSON.stringify({
        includeDetailedScans: true,
        trackingInfo: [{ trackingNumberInfo: { trackingNumber } }],
      }),
    });
    const raw = await readJson("fedex", res, "Track");
    const tr = raw?.output?.completeTrackResults?.[0]?.trackResults?.[0];
    if (!tr) throw new CarrierError("fedex", "No trackResults in response", res.status, raw);
    if (tr.error) {
      throw new CarrierError("fedex", `${tr.error.code}: ${tr.error.message}`, res.status, raw);
    }

    const events: TrackingEvent[] = (tr.scanEvents ?? []).map((e: any) => ({
      timestamp: e.date ?? "",
      status: mapCode(e.derivedStatusCode ?? e.eventType),
      description: e.eventDescription ?? "",
      location: loc(e.scanLocation),
      carrierCode: e.eventType,
    }));

    const latest = tr.latestStatusDetail ?? {};
    const times: any[] = tr.dateAndTimes ?? [];
    const pick = (t: string) => times.find((d) => d.type === t)?.dateTime as string | undefined;
    const eta = pick("ESTIMATED_DELIVERY") ?? tr.estimatedDeliveryTimeWindow?.window?.ends;
    const win = tr.estimatedDeliveryTimeWindow?.window;

    return {
      carrier: "fedex",
      trackingNumber,
      status: [latest.derivedCode, latest.code].map(mapCode).find((s) => s !== "unknown") ?? "unknown",
      statusText: latest.statusByLocale ?? latest.description ?? "",
      etaDate: eta?.slice(0, 10),
      etaWindow:
        win?.begins && win?.ends ? `${win.begins.slice(11, 16)}–${win.ends.slice(11, 16)}` : undefined,
      deliveredAt: pick("ACTUAL_DELIVERY"),
      lastLocation: loc(latest.scanLocation) ?? events.find((e) => e.location)?.location,
      events,
      url: `https://www.fedex.com/fedextrack/?trknbr=${encodeURIComponent(trackingNumber)}`,
      raw,
    };
  }
}
