import { FedexAdapter } from "../carriers/fedex.ts";
import { UpsAdapter } from "../carriers/ups.ts";
import { UspsAdapter } from "../carriers/usps.ts";
import { SeventeenTrack } from "../carriers/seventeentrack.ts";
import type { Env } from "./env.ts";
import { ensureSchema } from "./migrate.ts";
import { OWNER, type Uid } from "./db.ts";
import { getPerson } from "./people.ts";

/**
 * Keys and setup values the apps can set, kept in the `settings` table. A value set the old way
 * (a Worker secret or var) always wins, so a server configured with `wrangler secret put` keeps
 * working exactly as before and the apps show that key as set on the server.
 *
 * Keys are encrypted with a key derived from APP_PASSWORD, so a database export or the D1
 * console doesn't show them. Changing APP_PASSWORD means entering them again.
 *
 * On a shared server everyone else has their own keys and values. Worker secrets and vars are
 * the owner's; someone else gets the owner's keys only where the owner shares them (one switch
 * per service, on by default), and none of the owner's setup values.
 */

/** Encrypted; the API never returns them. */
const SECRET = ["ANTHROPIC_API_KEY", "FEDEX_CLIENT_ID", "FEDEX_CLIENT_SECRET", "UPS_CLIENT_ID", "UPS_CLIENT_SECRET", "USPS_CLIENT_ID", "USPS_CLIENT_SECRET", "SEVENTEEN_TRACK_KEY"] as const;
/** Plain text; shown in the apps. */
const PLAIN = ["INGEST_ADDRESS", "FORWARDER", "OWNER_NAME", "PICKUP_IS_DELIVERED", "SHARE_FEDEX", "SHARE_UPS", "SHARE_USPS", "SHARE_ANTHROPIC", "SHARE_SEVENTEEN_TRACK"] as const;

type SecretName = (typeof SECRET)[number];
type PlainName = (typeof PLAIN)[number];
type Name = SecretName | PlainName;

const isSecret = (n: string): n is SecretName => (SECRET as readonly string[]).includes(n);

/** The services, as the apps see them, and the settings behind each. */
export const SERVICES = {
  fedex: { id: "FEDEX_CLIENT_ID", secret: "FEDEX_CLIENT_SECRET" },
  ups: { id: "UPS_CLIENT_ID", secret: "UPS_CLIENT_SECRET" },
  usps: { id: "USPS_CLIENT_ID", secret: "USPS_CLIENT_SECRET" },
  anthropic: { key: "ANTHROPIC_API_KEY" },
  seventeen_track: { key: "SEVENTEEN_TRACK_KEY" },
} as const;
export type Service = keyof typeof SERVICES;

/** The owner's switch for each service: "0" keeps it to themselves; unset shares it. */
const SHARE = { fedex: "SHARE_FEDEX", ups: "SHARE_UPS", usps: "SHARE_USPS", anthropic: "SHARE_ANTHROPIC", seventeen_track: "SHARE_SEVENTEEN_TRACK" } as const satisfies Record<Service, PlainName>;
const serviceNames = (svc: Service): Name[] => {
  const s = SERVICES[svc];
  return "key" in s ? [s.key] : [s.id, s.secret];
};

export const VALUES = { owner_name: "OWNER_NAME", forwarder: "FORWARDER", ingest_address: "INGEST_ADDRESS", pickup_is_delivered: "PICKUP_IS_DELIVERED" } as const satisfies Record<string, PlainName>;
export type ValueField = keyof typeof VALUES;

/** withSettings keeps the Worker's own env here, to tell secrets from saved settings. */
const RAW = Symbol("worker env");
const workerEnv = (env: Env): Env => ((env as unknown as Record<symbol, Env>)[RAW] ?? env);

/** Set as a Worker secret or var (not saved from the apps). Those are the owner's, so only the owner sees them this way. */
const fromEnv = (env: Env, n: Name, uid: Uid = OWNER) => {
  if (uid !== OWNER) return undefined;
  const v = (workerEnv(env) as unknown as Record<string, unknown>)[n];
  return typeof v === "string" && v.trim() !== "" ? v : undefined;
};

interface Stored {
  values: Partial<Record<Name, string>>;
  /** Saved but can't be read: APP_PASSWORD changed since. */
  unreadable: Set<Name>;
}

async function readStored(env: Env, uid: Uid): Promise<Stored> {
  const out: Stored = { values: {}, unreadable: new Set() };
  const { results } = await env.DB.prepare("SELECT key, value FROM settings WHERE user_id = ?").bind(uid).all<{ key: string; value: string }>();
  for (const r of results) {
    const name = r.key as Name;
    if (!isSecret(name) && !(PLAIN as readonly string[]).includes(name)) continue;
    if (!isSecret(name)) {
      out.values[name] = r.value;
      continue;
    }
    const v = await decrypt(env, r.value, uid).catch(() => undefined);
    if (v === undefined) out.unreadable.add(name);
    else out.values[name] = v;
  }
  return out;
}

/** Brings the database schema up to date the first time it runs (and imports secrets, once, if asked). */
export async function prepare(env: Env): Promise<Env> {
  if (!env.DB) return env;
  try {
    await ensureSchema(env.DB);
    if (env.IMPORT_SECRETS === "1") await (imported ??= importSecrets(env));
  } catch (e) {
    console.error("schema", e);
  }
  return env;
}

/**
 * The Env one person's requests see. The owner: Worker secrets and vars, with saved settings
 * filling the gaps. Anyone else: their own saved settings, their server-given forwarding address,
 * and the owner's keys for services the owner shares that they haven't set themselves.
 */
export async function withSettings(env: Env, uid: Uid): Promise<Env> {
  env = workerEnv(env);
  if (!env.DB) return env;
  try {
    const { values } = await readStored(env, uid);
    const merged: Record<string | symbol, unknown> = { ...env, [RAW]: env };
    if (uid === OWNER) {
      for (const [k, v] of Object.entries(values)) if (!fromEnv(env, k as Name)) merged[k] = v;
      return merged as unknown as Env;
    }
    for (const n of [...SECRET, ...PLAIN]) delete merged[n];
    const person = await getPerson(env.DB, uid);
    for (const [k, v] of Object.entries(values)) if (k !== "INGEST_ADDRESS" && !k.startsWith("SHARE_")) merged[k] = v;
    merged.INGEST_ADDRESS = person?.ingest_address ?? undefined;
    merged.OWNER_NAME = values.OWNER_NAME ?? person?.name ?? undefined;
    const owner = await withSettings(env, OWNER);
    for (const svc of Object.keys(SERVICES) as Service[]) {
      const names = serviceNames(svc);
      if (names.every((n) => merged[n])) continue;
      if (!isShared(owner, svc) || !names.every((n) => (owner as unknown as Record<string, unknown>)[n])) continue;
      for (const n of names) merged[n] = (owner as unknown as Record<string, unknown>)[n];
    }
    return merged as unknown as Env;
  } catch (e) {
    console.error("settings", e);
    return env;
  }
}

const isShared = (ownerEnv: Env, svc: Service) => (ownerEnv as unknown as Record<string, string | undefined>)[SHARE[svc]] !== "0";

let imported: Promise<void> | undefined;

/**
 * Moves keys set as Worker secrets into the settings table (encrypted), so the secrets can be
 * deleted and the keys managed from the apps. Turned on for one deploy with IMPORT_SECRETS=1.
 * Logs names only.
 */
async function importSecrets(env: Env): Promise<void> {
  const ts = new Date().toISOString();
  const names: Name[] = [];
  const stmts: D1PreparedStatement[] = [];
  for (const n of [...SECRET, ...PLAIN]) {
    const v = fromEnv(env, n);
    if (!v) continue;
    const stored = isSecret(n) ? await encrypt(env, v, OWNER) : v;
    if (isSecret(n) && (await decrypt(env, stored, OWNER)) !== v) throw new Error(`import: ${n} didn't round-trip`);
    names.push(n);
    stmts.push(
      env.DB.prepare(
        "INSERT INTO settings (user_id, key, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
      ).bind(OWNER, n, stored, ts),
    );
  }
  if (stmts.length) await env.DB.batch(stmts);
  console.log("imported settings:", names.join(", ") || "(none)");
}

// MARK: What the apps see

/**
 * Where a key comes from: "server" (a Worker secret), "app" (saved by this person), "shared"
 * (the owner's, which they share), or null.
 */
type KeyState = { source: "server" | "app" | "shared" | null; hint?: string; error?: string };

/**
 * Which keys are set and where, never the keys themselves. The last 4 of an ID help tell
 * accounts apart (only for your own). The owner also gets `shared`: their switch per service.
 */
export async function describeSettings(env: Env, uid: Uid) {
  const stored = await readStored(env, uid);
  const resolved = (await withSettings(env, uid)) as unknown as Record<string, string | undefined>;
  const state = (names: Name[], hintFrom?: Name): KeyState => {
    if (names.every((n) => fromEnv(env, n, uid))) return { source: "server" };
    if (names.some((n) => stored.unreadable.has(n))) return { source: null, error: "Saved before the server password changed. Enter it again." };
    if (names.every((n) => stored.values[n] || fromEnv(env, n, uid))) {
      const h = hintFrom && (stored.values[hintFrom] ?? fromEnv(env, hintFrom, uid));
      return { source: "app", ...(h && h.length > 8 ? { hint: h.slice(-4) } : {}) };
    }
    if (uid !== OWNER && names.every((n) => resolved[n])) return { source: "shared" };
    return { source: null };
  };
  const keys = Object.fromEntries((Object.keys(SERVICES) as Service[]).map((svc) => {
    const s = SERVICES[svc];
    return [svc, "key" in s ? state([s.key]) : state([s.id, s.secret], s.id)];
  })) as Record<Service, KeyState>;
  const values = Object.fromEntries(
    Object.entries(VALUES).map(([field, n]) => {
      // Someone else's forwarding address is given by the server; their name defaults to theirs.
      if (uid !== OWNER && (n === "INGEST_ADDRESS" || n === "OWNER_NAME")) return [field, { value: resolved[n] ?? null, locked: n === "INGEST_ADDRESS" }];
      const env_ = fromEnv(env, n, uid);
      return [field, { value: env_ ?? stored.values[n] ?? null, locked: !!env_ }];
    }),
  ) as Record<ValueField, { value: string | null; locked: boolean }>;
  if (uid !== OWNER) return { keys, values };
  const shared = Object.fromEntries((Object.keys(SERVICES) as Service[]).map((svc) => [svc, resolved[SHARE[svc]] !== "0"])) as Record<Service, boolean>;
  return { keys, values, shared };
}

// MARK: Saving

export class SettingsError extends Error {
  readonly field: string;
  readonly status: 400 | 409;
  constructor(message: string, field: string, status: 400 | 409 = 400) {
    super(message);
    this.field = field;
    this.status = status;
  }
}

const NAMES: Record<Service, string> = { fedex: "FedEx", ups: "UPS", usps: "USPS", anthropic: "Anthropic", seventeen_track: "17TRACK" };

/**
 * Applies a change from the apps. Each service is `{ client_id, client_secret }` (or `{ key }`),
 * or null to remove it; each value is a string, or null/"" to clear it. New keys are tried before
 * they're saved, so a typo shows up right away instead of on the next lookup.
 */
export async function saveSettings(env: Env, uid: Uid, body: unknown): Promise<void> {
  if (!body || typeof body !== "object") throw new SettingsError("Expected a JSON object", "body");
  const b = body as Record<string, unknown>;
  const writes: { name: Name; value: string | null }[] = [];

  for (const svc of Object.keys(SERVICES) as Service[]) {
    if (!(svc in b)) continue;
    const s = SERVICES[svc];
    const names: Name[] = "key" in s ? [s.key] : [s.id, s.secret];
    if (names.some((n) => fromEnv(env, n, uid))) {
      throw new SettingsError(`${NAMES[svc]} is set on the server as a Cloudflare secret. Change it there.`, svc, 409);
    }
    const v = b[svc];
    if (v === null) {
      for (const n of names) writes.push({ name: n, value: null });
      continue;
    }
    const o = (v ?? {}) as Record<string, unknown>;
    const str = (k: string) => (typeof o[k] === "string" ? (o[k] as string).trim() : "");
    if ("key" in s) {
      const key = str("key");
      if (!key) throw new SettingsError(`Enter the ${NAMES[svc]} key.`, svc);
      await check(svc, { key }, env);
      writes.push({ name: s.key, value: key });
    } else {
      const id = str("client_id");
      const secret = str("client_secret");
      if (!id || !secret) throw new SettingsError(`Enter both the ${NAMES[svc]} ID and secret.`, svc);
      await check(svc, { id, secret }, env);
      writes.push({ name: s.id, value: id }, { name: s.secret, value: secret });
    }
  }

  // The owner's switches: which of their keys other people on the server may use.
  if ("share" in b) {
    if (uid !== OWNER) throw new SettingsError("Only the server's owner shares keys.", "share", 409);
    const sh = b.share;
    if (!sh || typeof sh !== "object") throw new SettingsError("Expected { service: true or false }.", "share");
    for (const [svc, on] of Object.entries(sh as Record<string, unknown>)) {
      if (!(svc in SHARE) || typeof on !== "boolean") throw new SettingsError("Expected { service: true or false }.", "share");
      writes.push({ name: SHARE[svc as Service], value: on ? null : "0" });
    }
  }

  for (const [field, n] of Object.entries(VALUES) as [ValueField, PlainName][]) {
    if (!(field in b)) continue;
    if (uid !== OWNER && field === "ingest_address") throw new SettingsError("Your forwarding address is set by the server.", field, 409);
    if (fromEnv(env, n, uid)) throw new SettingsError("This is set on the server. Change it there.", field, 409);
    const v = b[field];
    if (field === "pickup_is_delivered") {
      // Unset means yes, so only "no" is saved.
      if (v !== null && typeof v !== "boolean") throw new SettingsError("Expected true or false.", field);
      writes.push({ name: n, value: v === false ? "0" : null });
      continue;
    }
    const s = typeof v === "string" ? v.trim() : "";
    if (s && (field === "forwarder" || field === "ingest_address") && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) {
      throw new SettingsError("That doesn't look like an email address.", field);
    }
    writes.push({ name: n, value: s || null });
  }

  if (!writes.length) return;
  const db = env.DB;
  // New carrier keys: packages the apps were reading from that carrier's site go back to the API.
  const carriers = (["fedex", "ups", "usps"] as const).filter((c) => c in b && b[c] !== null);
  const ts = new Date().toISOString();
  const stmts = await Promise.all(
    writes.map(async (w) =>
      w.value === null
        ? db.prepare("DELETE FROM settings WHERE user_id = ? AND key = ?").bind(uid, w.name)
        : db
            .prepare("INSERT INTO settings (user_id, key, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
            .bind(uid, w.name, isSecret(w.name) ? await encrypt(env, w.value, uid) : w.value, ts),
    ),
  );
  for (const c of carriers) {
    stmts.push(
      db
        .prepare("UPDATE shipments SET aggregator = NULL, next_poll_at = ? WHERE user_id = ? AND carrier = ? AND aggregator = 'web' AND archived_at IS NULL AND status != 'delivered'")
        .bind(ts, uid, c),
    );
  }
  // Packages waiting at a pickup point now: shown the new way right away.
  if ("pickup_is_delivered" in b && !fromEnv(env, "PICKUP_IS_DELIVERED", uid)) {
    stmts.push(
      b.pickup_is_delivered === false
        ? db
            .prepare("UPDATE shipments SET status = 'ready_for_pickup', delivered_at = NULL, next_poll_at = ?, updated_at = ? WHERE user_id = ? AND status = 'delivered' AND status_text = 'Ready for pickup' AND archived_at IS NULL")
            .bind(ts, ts, uid)
        : db
            .prepare("UPDATE shipments SET status = 'delivered', delivered_at = COALESCE(last_event_at, updated_at), next_poll_at = NULL, updated_at = ? WHERE user_id = ? AND status = 'ready_for_pickup'")
            .bind(ts, uid),
    );
  }
  await db.batch(stmts);
}

/** One cheap call with the new credentials. Throws a SettingsError when the service says no. */
async function check(svc: Service, c: { id?: string; secret?: string; key?: string }, env: Env): Promise<void> {
  const sandbox = env.CARRIER_ENV === "sandbox";
  try {
    switch (svc) {
      case "fedex":
        return await new FedexAdapter({ clientId: c.id!, clientSecret: c.secret!, sandbox }).verify();
      case "ups":
        return await new UpsAdapter({ clientId: c.id!, clientSecret: c.secret!, sandbox }).verify();
      case "usps":
        return await new UspsAdapter({ clientId: c.id!, clientSecret: c.secret!, sandbox }).verify();
      case "seventeen_track":
        await new SeventeenTrack(c.key!).quota();
        return;
      case "anthropic": {
        const res = await fetch("https://api.anthropic.com/v1/models?limit=1", {
          headers: { "x-api-key": c.key!, "anthropic-version": "2023-06-01" },
        });
        if (!res.ok) throw new Error(res.status === 401 ? "invalid key" : `HTTP ${res.status}`);
        return;
      }
    }
  } catch (e) {
    const why = e instanceof Error ? e.message.replace(/^\[\w+\]\s*/, "") : String(e);
    // A refusal is the usual case; anything else (an outage, a timeout) is worth showing.
    const refused = /\b(400|401|403)\b|invalid key/i.test(why);
    throw new SettingsError(refused ? `${NAMES[svc]} didn't accept these keys.` : `Couldn't check with ${NAMES[svc]}: ${why}`, svc);
  }
}

// MARK: Encryption

const enc = new TextEncoder();
let cached: { password: string; key: Promise<CryptoKey> } | undefined;

function settingsKey(env: Env): Promise<CryptoKey> {
  const password = env.APP_PASSWORD ?? "";
  if (cached?.password !== password) {
    cached = {
      password,
      key: crypto.subtle
        .importKey("raw", enc.encode(password), "HKDF", false, ["deriveKey"])
        .then((base) =>
          crypto.subtle.deriveKey(
            { name: "HKDF", hash: "SHA-256", salt: enc.encode("inbound-settings"), info: enc.encode("v1") },
            base,
            { name: "AES-GCM", length: 256 },
            false,
            ["encrypt", "decrypt"],
          ),
        ),
    };
  }
  return cached.key;
}

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Someone else's keys are bound to them (the owner's stay as they were saved), so a row copied to another person won't decrypt. */
const bound = (uid: Uid) => (uid === OWNER ? {} : { additionalData: enc.encode(`user:${uid}`) });

async function encrypt(env: Env, plain: string, uid: Uid): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, ...bound(uid) }, await settingsKey(env), enc.encode(plain)));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return "v1:" + b64(out);
}

async function decrypt(env: Env, stored: string, uid: Uid): Promise<string> {
  if (!stored.startsWith("v1:")) throw new Error("unknown format");
  const raw = unb64(stored.slice(3));
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.slice(0, 12), ...bound(uid) }, await settingsKey(env), raw.slice(12));
  return new TextDecoder().decode(pt);
}
