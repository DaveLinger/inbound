// Slows password guessing: after 10 different wrong passwords in a minute from one address, that
// address can't try a password for a minute, right or wrong. Repeating the same wrong password
// (an app that hasn't heard about the new one) counts once. Session tokens and the web page's
// cookie are long and random, so they're never held up.
import type { Env } from "./env.ts";
import { sha256 } from "./people.ts";

const LIMIT = 10;
const MINUTE = 60_000;

interface Tries {
  since: number;
  wrong: Set<string>;
  blockedUntil: number;
}
// Per Worker instance. Cloudflare's rate limit (LOGIN_LIMIT) counts across instances where the
// deploy has it; copies made before it was added have only this.
const tries = new Map<string, Tries>();

/** Who's asking: their address, or the /64 network for IPv6 (one home has a whole one to pick from). */
export function addressKey(ip: string | null): string {
  if (!ip?.includes(":")) return ip ?? "local";
  const [head = "", tail] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const all = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return all.slice(0, 4).join(":");
}

const from = (req: Request) => addressKey(req.headers.get("cf-connecting-ip"));

/** Whether this address has to wait before trying another password. */
export function mustWait(req: Request, now = Date.now()): boolean {
  return (tries.get(from(req))?.blockedUntil ?? 0) > now;
}

export async function wrongPassword(env: Env, req: Request, password: string, now = Date.now()): Promise<void> {
  const key = from(req);
  const hash = await sha256(password);
  let t = tries.get(key);
  if (!t || now - t.since >= MINUTE) {
    if (tries.size >= 1000) for (const [k, v] of tries) if (now - v.since >= MINUTE && v.blockedUntil <= now) tries.delete(k);
    tries.set(key, (t = { since: now, wrong: new Set(), blockedUntil: t?.blockedUntil ?? 0 }));
  }
  if (t.wrong.has(hash)) return;
  t.wrong.add(hash);
  const ok = env.LOGIN_LIMIT ? (await env.LOGIN_LIMIT.limit({ key }).catch(() => ({ success: true }))).success : true;
  if (!ok || t.wrong.size >= LIMIT) t.blockedUntil = now + MINUTE;
}

export const WAIT_MESSAGE = "Too many wrong passwords. Try again in a minute.";
