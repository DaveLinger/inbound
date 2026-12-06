// Carrier-agnostic shapes. Adapters use only `fetch`, so they run unchanged
// in Node, Bun, or a Cloudflare Worker.

export type CarrierId = "ups" | "fedex" | "usps";

export type ShipmentStatus =
  | "label_created"
  | "in_transit"
  | "out_for_delivery"
  /** Waiting at a pickup point (when the pickup setting doesn't count that as delivered). */
  | "ready_for_pickup"
  | "delivered"
  | "exception"
  | "unknown";

export interface TrackingEvent {
  /** ISO 8601. Local carrier time with no offset when the carrier gives none. */
  timestamp: string;
  status: ShipmentStatus;
  description: string;
  location?: string;
  carrierCode?: string;
}

export interface TrackingResult {
  carrier: CarrierId;
  trackingNumber: string;
  status: ShipmentStatus;
  statusText: string;
  /** YYYY-MM-DD */
  etaDate?: string;
  /** e.g. "10:30–14:30" */
  etaWindow?: string;
  deliveredAt?: string;
  lastLocation?: string;
  events: TrackingEvent[];
  /** Carrier-provided public tracking page. */
  url: string;
  raw: unknown;
}

export interface CarrierCredentials {
  clientId: string;
  clientSecret: string;
  sandbox?: boolean;
}

export interface CarrierAdapter {
  id: CarrierId;
  track(trackingNumber: string): Promise<TrackingResult>;
}

export class CarrierError extends Error {
  readonly carrier: CarrierId;
  readonly httpStatus: number | undefined;
  readonly body: unknown;
  constructor(carrier: CarrierId, message: string, httpStatus?: number, body?: unknown) {
    super(`[${carrier}] ${message}`);
    this.carrier = carrier;
    this.httpStatus = httpStatus;
    this.body = body;
  }
}
