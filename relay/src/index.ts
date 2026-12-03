// Inbound push relay. One small Worker holds the APNs key, so a self-hosted Inbound server
// can notify its owner's iPhone and Mac without its own Apple Developer account.
//
//   POST /v1/register  { token, sandbox }  ->  { handle }
//     Called by the app. The handle is the device token sealed with HANDLE_KEY (AES-GCM):
//     servers never see raw device tokens and can only reach devices whose app gave them a handle.
//   POST /v1/send      { handle, title, body, threadId?, collapseId?, category?, data? }  ->  { ok } | 410 { gone }
//     Called by an Inbound server. 410 means the app was deleted or turned notifications off.
//   POST /v1/send      { handle, background: true, data? }
//     A silent push: nothing is shown; the app gets a few seconds in the background (Inbound
//     uses it to read carrier tracking pages). Apple limits how often these get through.
//
// Nothing is stored here.

export interface Env {
  /** The .p8 contents (PEM) of the team's APNs auth key. */
  APNS_KEY: string;
  APNS_KEY_ID: string;
  APNS_TEAM_ID: string;
  /** The app's bundle ID; APNs calls this the topic. */
  APNS_TOPIC: string;
  /** 32 random bytes, base64: seals device tokens into handles. */
  HANDLE_KEY: string;
  /** Optional per-handle send limit (Workers rate limiting). */
  SEND_LIMIT?: RateLimit;
}

interface Sealed {
  v: 1;
  /** Device token, hex. */
  t: string;
  /** "s" sandbox (debug builds), "p" production (TestFlight / App Store). */
  e: "s" | "p";
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (req.method === "GET" && url.pathname === "/health") return new Response("ok");
    if (req.method !== "POST") return json({ error: "not found" }, 404);
    const body = await req.json<Record<string, unknown>>().catch(() => null);
    if (!body || typeof body !== "object") return json({ error: "send JSON" }, 400);
    try {
      if (url.pathname === "/v1/register") return await register(body, env);
      if (url.pathname === "/v1/send") return await send(body, env);
    } catch (err) {
      console.error(err);
      return json({ error: "relay error" }, 500);
    }
    return json({ error: "not found" }, 404);
  },
} satisfies ExportedHandler<Env>;

async function register(b: Record<string, unknown>, env: Env): Promise<Response> {
  const token = typeof b.token === "string" ? b.token.toLowerCase() : "";
  if (!/^[0-9a-f]{64,200}$/.test(token)) return json({ error: "token must be the device token in hex" }, 400);
  const sealed: Sealed = { v: 1, t: token, e: b.sandbox === true ? "s" : "p" };
  return json({ handle: await seal(sealed, env) });
}

async function send(b: Record<string, unknown>, env: Env): Promise<Response> {
  const str = (k: string, max: number) => (typeof b[k] === "string" ? (b[k] as string).slice(0, max) : undefined);
  const handle = str("handle", 600);
  const title = str("title", 200);
  const text = str("body", 1500);
  const background = b.background === true;
  if (!handle || (!title && !background)) return json({ error: "handle and title are required" }, 400);
  const dev = await unseal(handle, env);
  if (!dev) return json({ error: "unknown handle" }, 400);
  if (env.SEND_LIMIT) {
    const { success } = await env.SEND_LIMIT.limit({ key: handle.slice(0, 64) });
    if (!success) return json({ error: "too many notifications; try again in a minute" }, 429);
  }

  const aps: Record<string, unknown> = background ? { "content-available": 1 } : { alert: { title, ...(text ? { body: text } : {}) }, sound: "default" };
  const threadId = str("threadId", 64);
  if (threadId) aps["thread-id"] = threadId;
  // The app's notification buttons ("delivered" → Archive, "package" → Open).
  const category = str("category", 32);
  if (category && /^[a-z_]+$/i.test(category)) aps.category = category;
  const data = b.data && typeof b.data === "object" && !Array.isArray(b.data) ? (b.data as Record<string, unknown>) : {};
  const payload = JSON.stringify({ ...data, aps });
  if (payload.length > 4000) return json({ error: "notification too large" }, 400);

  const host = dev.e === "s" ? "api.sandbox.push.apple.com" : "api.push.apple.com";
  const headers: Record<string, string> = {
    authorization: `bearer ${await providerToken(env)}`,
    "apns-topic": env.APNS_TOPIC,
    // Apple requires priority 5 for background pushes.
    "apns-push-type": background ? "background" : "alert",
    "apns-priority": background ? "5" : "10",
    "content-type": "application/json",
  };
  const collapse = str("collapseId", 64);
  if (collapse) headers["apns-collapse-id"] = collapse;
  const res = await fetch(`https://${host}/3/device/${dev.t}`, { method: "POST", headers, body: payload });
  if (res.ok) return json({ ok: true });
  const reason = (await res.json<{ reason?: string }>().catch(() => ({}) as { reason?: string })).reason ?? `HTTP ${res.status}`;
  // The app is gone, or this token belongs to the other environment: the server should forget it.
  if (res.status === 410 || reason === "BadDeviceToken" || reason === "DeviceTokenNotForTopic") return json({ gone: true, reason }, 410);
  if (res.status === 403 && reason === "ExpiredProviderToken") cached = null;
  return json({ error: `APNs: ${reason}` }, 502);
}

// --- Handles: AES-GCM over the device token, base64url(iv || ciphertext) ---

let aesKey: CryptoKey | null = null;
async function handleKey(env: Env): Promise<CryptoKey> {
  aesKey ??= await crypto.subtle.importKey("raw", b64decode(env.HANDLE_KEY), "AES-GCM", false, ["encrypt", "decrypt"]);
  return aesKey;
}

async function seal(s: Sealed, env: Env): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await handleKey(env), new TextEncoder().encode(JSON.stringify(s))));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return b64url(out);
}

async function unseal(handle: string, env: Env): Promise<Sealed | null> {
  try {
    const raw = b64decode(handle.replace(/-/g, "+").replace(/_/g, "/"));
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.slice(0, 12) }, await handleKey(env), raw.slice(12));
    const s = JSON.parse(new TextDecoder().decode(pt)) as Sealed;
    return s.v === 1 && /^[0-9a-f]+$/.test(s.t) ? s : null;
  } catch {
    return null;
  }
}

// --- APNs provider token: an ES256 JWT, reused for 40 minutes (Apple allows up to 60) ---

let cached: { token: string; at: number } | null = null;
let signingKey: CryptoKey | null = null;

async function providerToken(env: Env): Promise<string> {
  if (cached && Date.now() - cached.at < 40 * 60_000) return cached.token;
  signingKey ??= await crypto.subtle.importKey(
    "pkcs8",
    b64decode(env.APNS_KEY.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "")),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const enc = (o: object) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const input = `${enc({ alg: "ES256", kid: env.APNS_KEY_ID })}.${enc({ iss: env.APNS_TEAM_ID, iat: Math.floor(Date.now() / 1000) })}`;
  // WebCrypto returns the raw r||s signature JWT wants.
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signingKey, new TextEncoder().encode(input)));
  cached = { token: `${input}.${b64url(sig)}`, at: Date.now() };
  return cached.token;
}

function b64decode(s: string): Uint8Array {
  const bin = atob(s);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function b64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
