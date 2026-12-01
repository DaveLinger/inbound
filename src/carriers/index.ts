import { FedexAdapter } from "./fedex.ts";
import { UpsAdapter } from "./ups.ts";
import { UspsAdapter } from "./usps.ts";
import type { CarrierAdapter, CarrierId } from "./types.ts";

export * from "./types.ts";
export { detectCarriers, normalizeTrackingNumber } from "./detect.ts";

/** Any object holding <CARRIER>_CLIENT_ID / _SECRET (process.env, a Worker Env). */
export type CarrierEnv = object;

/** Builds an adapter from env vars; returns undefined when its credentials aren't set. */
export function createAdapter(id: CarrierId, envObj: CarrierEnv): CarrierAdapter | undefined {
  const env = envObj as Record<string, unknown>;
  const prefix = id.toUpperCase();
  const clientId = env[`${prefix}_CLIENT_ID`];
  const clientSecret = env[`${prefix}_CLIENT_SECRET`];
  if (typeof clientId !== "string" || typeof clientSecret !== "string" || !clientId || !clientSecret) return undefined;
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
