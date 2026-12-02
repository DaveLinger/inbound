// UPS Tracking API v1 — https://developer.ups.com/tag/Tracking
// Auth: OAuth2 client credentials (HTTP Basic client_id:client_secret).
import { TokenCache, compactDateTime, joinLocation, readJson } from "./http.ts";
import type {
  CarrierAdapter,
  CarrierCredentials,
  ShipmentStatus,
  TrackingEvent,
  TrackingResult,
} from "./types.ts";

const HOSTS = { prod: "https://onlinetools.ups.com", sandbox: "https://wwwcie.ups.com" };

// UPS activity status.type: M=manifest/label, P=pickup, I=in transit,
// O=out for delivery, D=delivered, X=exception, RS=returned to shipper.
function mapType(type?: string, code?: string): ShipmentStatus {
  switch (type) {
    case "M":
    case "MV":
      return "label_created";
    case "P":
    case "I":
      return "in_transit";
    case "O":
      return "out_for_delivery";
    case "D":
      return "delivered";
    case "X":
    case "RS":
      return "exception";
  }
  if (code === "OT") return "out_for_delivery";
  return "unknown";
}

export class UpsAdapter implements CarrierAdapter {
  readonly id = "ups" as const;
  private readonly host: string;
  private readonly tokens: TokenCache;

  constructor(creds: CarrierCredentials) {
    this.host = creds.sandbox ? HOSTS.sandbox : HOSTS.prod;
    this.tokens = new TokenCache(async () => {
      const res = await fetch(`${this.host}/security/v1/oauth/token`, {
        method: "POST",
        headers: {
          Authorization: `Basic ${btoa(`${creds.clientId}:${creds.clientSecret}`)}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: "grant_type=client_credentials",
      });
      const body = await readJson("ups", res, "OAuth token");
      return { token: body.access_token, expiresIn: Number(body.expires_in ?? 3600) };
    });
  }

  /** Fetches a token: proves the credentials work without tracking anything. */
  async verify(): Promise<void> {
    await this.tokens.get();
  }

  async track(trackingNumber: string): Promise<TrackingResult> {
    const token = await this.tokens.get();
    const url = new URL(`${this.host}/api/track/v1/details/${encodeURIComponent(trackingNumber)}`);
    url.searchParams.set("locale", "en_US");
    url.searchParams.set("returnSignature", "false");
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        transId: crypto.randomUUID().replaceAll("-", "").slice(0, 32),
        transactionSrc: "inbound",
      },
    });
    const raw = await readJson("ups", res, "Track");
    const pkg = raw?.trackResponse?.shipment?.[0]?.package?.[0] ?? {};

    const events: TrackingEvent[] = (pkg.activity ?? []).map((a: any) => ({
      timestamp: compactDateTime(a.date, a.time) ?? "",
      status: mapType(a.status?.type, a.status?.code),
      description: a.status?.description?.trim() ?? "",
      location: joinLocation(
        a.location?.address?.city,
        a.location?.address?.stateProvince,
        a.location?.address?.countryCode,
      ),
      carrierCode: a.status?.code,
    }));

    const current = pkg.currentStatus;
    const status = events[0]?.status ?? mapType(undefined, current?.code);
    const deliveryDates: any[] = pkg.deliveryDate ?? [];
    // SDD = scheduled, RDD = rescheduled, DEL = delivered.
    const eta =
      deliveryDates.find((d) => d.type === "RDD") ??
      deliveryDates.find((d) => d.type === "SDD");
    const delivered = deliveryDates.find((d) => d.type === "DEL");
    const win = pkg.deliveryTime;

    return {
      carrier: "ups",
      trackingNumber,
      status,
      statusText: current?.description?.trim() ?? events[0]?.description ?? "",
      etaDate: compactDateTime(eta?.date),
      etaWindow:
        win?.startTime && win?.endTime
          ? `${win.startTime.slice(0, 2)}:${win.startTime.slice(2, 4)}–${win.endTime.slice(0, 2)}:${win.endTime.slice(2, 4)}`
          : undefined,
      deliveredAt: delivered ? compactDateTime(delivered.date, win?.endTime) : undefined,
      lastLocation: events.find((e) => e.location)?.location,
      events,
      url: `https://www.ups.com/track?tracknum=${encodeURIComponent(trackingNumber)}`,
      raw,
    };
  }
}
