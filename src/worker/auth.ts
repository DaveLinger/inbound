// Signing in. The apps (and curl) send the password as basic auth on every request; the web page
// signs in once on its own page and keeps a cookie. The cookie is an HMAC of a fixed label keyed
// by the password, so changing APP_PASSWORD signs every browser out.

import { FAVICON, MARK } from "./brand.ts";

const COOKIE = "inbound_session";
const YEAR = 365 * 86_400;

async function sessionToken(password: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("inbound-web-session-v1")));
  return btoa(String.fromCharCode(...mac)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Compares without leaking where two strings first differ. */
function same(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/**
 * The Gmail script's key: it can only send emails in, so the script never holds the password.
 * Derived from the password, so changing APP_PASSWORD means pasting the script again.
 */
export async function gmailToken(password: string, uid = 1): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  // The owner's (person 1) stays what it was, so scripts already pasted keep working.
  const label = uid === 1 ? "inbound-gmail-script-v1" : `inbound-gmail-script-v1:${uid}`;
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(label)));
  return btoa(String.fromCharCode(...mac)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function gmailTokenMatches(given: string, password: string, uid = 1): Promise<boolean> {
  return same(given, await gmailToken(password, uid));
}

export function passwordMatches(given: string, password: string): boolean {
  return same(given, password);
}

/** The password from basic auth (any username), if the request has one. */
export function basicPassword(req: Request): string | null {
  const h = req.headers.get("authorization") ?? "";
  if (!/^basic /i.test(h)) return null;
  try {
    const decoded = atob(h.slice(6).trim());
    return decoded.slice(decoded.indexOf(":") + 1);
  } catch {
    return null;
  }
}

/** A session token sent as `Authorization: Bearer …`. */
export function bearerToken(req: Request): string | null {
  const m = /^bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "");
  return m ? m[1]! : null;
}

/** Basic auth with the server password (any username), or the web page's cookie: the owner. */
export async function isSignedIn(req: Request, password: string): Promise<boolean> {
  const h = req.headers.get("authorization") ?? "";
  if (/^basic /i.test(h)) {
    try {
      const decoded = atob(h.slice(6).trim());
      const pass = decoded.slice(decoded.indexOf(":") + 1);
      if (same(pass, password)) return true;
    } catch {
      // Not base64: fall through to the cookie.
    }
  }
  const cookie = (req.headers.get("cookie") ?? "").split(/;\s*/).find((c) => c.startsWith(COOKIE + "="));
  return !!cookie && same(cookie.slice(COOKIE.length + 1), await sessionToken(password));
}

export async function sessionCookie(password: string, url: string): Promise<string> {
  const secure = new URL(url).protocol === "https:" ? "; Secure" : "";
  return `${COOKIE}=${await sessionToken(password)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${YEAR}${secure}`;
}

export function clearedCookie(url: string): string {
  const secure = new URL(url).protocol === "https:" ? "; Secure" : "";
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);

export function loginPage(error?: string): string {
  return /* html */ `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#f6f5f2" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#141312" media="(prefers-color-scheme: dark)">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Inbound">
<title>Sign in · Inbound</title>
<link rel="icon" href="${FAVICON}">
<style>
:root { --bg: #f6f5f2; --panel: #ffffff; --ink: #1d1c1a; --muted: #6b6862; --line: #e4e1db; --warn: #b3261e; --arrow: #2a2722; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #141312; --panel: #1e1d1b; --ink: #f1efea; --muted: #a29e96; --line: #2f2d2a; --warn: #ff8a80; --arrow: #faf2e4; }
}
* { box-sizing: border-box; }
html, body { height: 100%; }
body { margin: 0; background: var(--bg); color: var(--ink); font: 15px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  display: flex; align-items: center; justify-content: center; padding: 24px 16px; }
main { width: 100%; max-width: 340px; display: flex; flex-direction: column; align-items: center; gap: 22px; }
.brand { display: flex; align-items: center; gap: 11px; }
.mark { height: 39px; width: auto; color: var(--arrow); }
h1 { margin: 0; font-size: 34px; font-weight: 700; letter-spacing: -0.025em; }
form { width: 100%; display: flex; flex-direction: column; gap: 12px; }
input[type=password] { width: 100%; font: inherit; font-size: 16px; color: var(--ink); background: var(--panel); border: 1px solid var(--line);
  border-radius: 10px; padding: 11px 13px; outline: none; }
input[type=password]:focus { border-color: var(--muted); }
button { font: inherit; font-weight: 600; border: 0; border-radius: 10px; padding: 11px 13px; background: var(--ink); color: var(--bg); cursor: pointer; }
.error { margin: 0; color: var(--warn); font-size: 14px; text-align: center; }
.hidden { position: absolute; left: -9999px; width: 1px; height: 1px; opacity: 0; }
</style>
</head>
<body>
<main>
  <div class="brand">${MARK}<h1>Inbound</h1></div>
  <form method="post" action="/login">
    <input class="hidden" type="text" name="username" value="Inbound" autocomplete="username" tabindex="-1" aria-hidden="true">
    <input type="password" name="password" placeholder="Password" aria-label="Password" autocomplete="current-password" autofocus required>
    <button type="submit">Sign In</button>
    ${error ? `<p class="error" role="alert">${esc(error)}</p>` : ""}
  </form>
</main>
</body>
</html>`;
}
