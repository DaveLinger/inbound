export interface Env {
  DB: D1Database;
  CARRIER_ENV?: string;
  TIMEZONE?: string;
  APP_PASSWORD?: string;
  /** Wrong passwords per address, counted across Worker instances (see guessing.ts). */
  LOGIN_LIMIT?: RateLimit;
  INGEST_ADDRESS?: string;
  FORWARDER?: string;
  /** The user's name; helps spot gifts shipping to someone else. */
  OWNER_NAME?: string;
  /** "0": a package at a pickup point shows as ready for pickup instead of delivered. */
  PICKUP_IS_DELIVERED?: string;
  ANTHROPIC_API_KEY?: string;
  FEDEX_CLIENT_ID?: string;
  FEDEX_CLIENT_SECRET?: string;
  UPS_CLIENT_ID?: string;
  UPS_CLIENT_SECRET?: string;
  USPS_CLIENT_ID?: string;
  USPS_CLIENT_SECRET?: string;
  /** 17TRACK API key: fallback tracking when a carrier API is unavailable. */
  SEVENTEEN_TRACK_KEY?: string;
  /** Days after delivery before a package moves to the Archive (default 1; 0 turns it off). */
  AUTO_ARCHIVE_DAYS?: string;
  /** Push relay that holds the APNs key (default https://push.linger.dev). */
  RELAY_URL?: string;
  /** Bundle IDs Sign in with Apple tokens may be for, comma-separated (default dev.linger.inbound). */
  APPLE_AUDIENCE?: string;
  /** "1" copies keys set as Worker secrets into the settings table, so the secrets can be deleted. */
  IMPORT_SECRETS?: string;
}
