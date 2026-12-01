import { FedexAdapter } from "./fedex.ts";
import { UpsAdapter } from "./ups.ts";
import { UspsAdapter } from "./usps.ts";
import type { CarrierAdapter, CarrierId } from "./types.ts";

export * from "./types.ts";
export { detectCarriers, normalizeTrackingNumber } from "./detect.ts";

export type CarrierEnv = Record<string, string | undefined>;

/** Builds an adapter from env vars; returns undefined when its credentials aren't set. */
export function createAdapter(id: CarrierId, env: CarrierEnv): CarrierAdapter | undefined {
  const prefix = id.toUpperCase();
  const clientId = env[`${prefix}_CLIENT_ID`];
  const clientSecret = env[`${prefix}_CLIENT_SECRET`];
  if (!clientId || !clientSecret) return undefined;
  const creds = { clientId, clientSecret, sandbox: env.CARRIER_ENV === "sandbox" };
  switch (id) {
    case "ups":
      return new UpsAdapter(creds);
    case "fedex":
      return new FedexAdapter(creds);
    case "usps":
      return new UspsAdapter(creds);
  }
}
