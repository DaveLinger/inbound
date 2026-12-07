// Sign in with Apple: checks the identity token the app gets from Apple (a JWT signed with one
// of Apple's published keys) and returns the person's stable Apple ID (`sub`).

const ISSUER = "https://appleid.apple.com";
const KEYS_URL = "https://appleid.apple.com/auth/keys";
/** The apps' bundle ID; a fork with its own ID sets APPLE_AUDIENCE. */
export const DEFAULT_AUDIENCE = "dev.linger.inbound";

interface Jwk { kid: string; kty: string; alg?: string; n: string; e: string }
let cache: { keys: Jwk[]; at: number } | undefined;
const DAY = 86_400_000;

async function appleKeys(refresh = false): Promise<Jwk[]> {
  if (!refresh && cache && Date.now() - cache.at < DAY) return cache.keys;
  const res = await fetch(KEYS_URL);
  if (!res.ok) throw new AppleError(`Apple's keys: ${res.status}`);
  const { keys } = (await res.json()) as { keys: Jwk[] };
  cache = { keys, at: Date.now() };
  return keys;
}

/** For tests. */
export function forgetAppleKeys() {
  cache = undefined;
}

const b64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));
const json = (s: string) => JSON.parse(new TextDecoder().decode(b64url(s)));

export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The Apple ID behind an identity token, after checking its signature, issuer, audience, expiry
 * and nonce. The app asks Apple with the SHA-256 of a random nonce and sends the nonce itself
 * here, so a token can't be replayed by someone who didn't start that sign-in.
 */
export async function verifyAppleToken(token: string, nonce: string, audiences: string[]): Promise<{ sub: string; email?: string }> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new AppleError("not a token");
  const [h, p, sig] = parts as [string, string, string];
  let header: { kid?: string; alg?: string }, claims: Record<string, unknown>;
  try {
    header = json(h);
    claims = json(p);
  } catch {
    throw new AppleError("not a token");
  }
  if (header.alg !== "RS256" || !header.kid) throw new AppleError("unexpected algorithm");
  let jwk = (await appleKeys()).find((k) => k.kid === header.kid);
  // Apple rotates its keys now and then: one look for a new one.
  if (!jwk) jwk = (await appleKeys(true)).find((k) => k.kid === header.kid);
  if (!jwk) throw new AppleError("unknown key");
  const key = await crypto.subtle.importKey("jwk", { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64url(sig), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) throw new AppleError("bad signature");
  if (claims.iss !== ISSUER) throw new AppleError("wrong issuer");
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.some((a) => audiences.includes(String(a)))) throw new AppleError("wrong audience");
  if (typeof claims.exp !== "number" || claims.exp * 1000 < Date.now()) throw new AppleError("expired");
  if (!nonce || claims.nonce !== (await sha256Hex(nonce))) throw new AppleError("wrong nonce");
  if (typeof claims.sub !== "string" || !claims.sub) throw new AppleError("no subject");
  return { sub: claims.sub, email: typeof claims.email === "string" ? claims.email : undefined };
}

export class AppleError extends Error {}
