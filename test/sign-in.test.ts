// Signing out ends a device's notifications, and password guessing is held up.
import assert from "node:assert/strict";
import { before, test } from "node:test";
import { ctx, d1 } from "./helpers/d1.ts";
import { app } from "../src/worker/api.ts";
import { addressKey } from "../src/worker/guessing.ts";
import { ensureSchema } from "../src/worker/migrate.ts";
import type { Env } from "../src/worker/env.ts";

const { shim, db } = d1();
const env = { DB: db, APP_PASSWORD: "the-right-password" } as Env;
const PREFS = { events: ["delivered"], outgoing: false, combine: true, quiet: null, timeZone: "America/New_York" };
before(() => ensureSchema(db));

const basic = (pw: string) => ({ Authorization: "Basic " + btoa("x:" + pw) });
async function call(method: string, path: string, headers: Record<string, string>, body?: unknown, e = env) {
  const x = ctx();
  const res = await app.request(path, { method, headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) }, e, x.ctx);
  await x.settle();
  return res;
}
const token = async () => ({ Authorization: `Bearer ${((await (await call("POST", "/api/auth/token", basic(env.APP_PASSWORD!), {})).json()) as { token: string }).token}` });
const devices = () => shim.rows("SELECT handle FROM devices ORDER BY handle").map((r) => r.handle);

test("a device's notifications end with its sign-in, here or from another device", async () => {
  const phone = await token(), ipad = await token();
  await call("PUT", "/api/devices", phone, { handle: "phone-handle-0123456789", prefs: PREFS });
  await call("PUT", "/api/devices", ipad, { handle: "ipad-handle-0123456789", prefs: PREFS });
  await call("PUT", "/api/devices", basic(env.APP_PASSWORD!), { handle: "mac-handle-0123456789", prefs: PREFS });
  assert.equal(devices().length, 3);
  await call("POST", "/api/auth/logout", phone);
  assert.deepEqual(devices(), ["ipad-handle-0123456789", "mac-handle-0123456789"]);
  const [other] = (await (await call("GET", "/api/auth/sessions", basic(env.APP_PASSWORD!))).json()) as { id: string }[];
  assert.equal((await call("DELETE", `/api/auth/sessions/${other!.id}`, basic(env.APP_PASSWORD!))).status, 204);
  assert.deepEqual(devices(), ["mac-handle-0123456789"]);
  // The server password has no session: the app removes its device itself.
  await call("POST", "/api/devices/remove", basic(env.APP_PASSWORD!), { handle: "mac-handle-0123456789" });
  assert.deepEqual(devices(), []);
});

test("signing in again another way moves the device to that sign-in", async () => {
  const phone = await token();
  const put = (h: Record<string, string>) => call("PUT", "/api/devices", h, { handle: "phone-handle-0123456789", prefs: PREFS });
  await put(phone);
  await put(basic(env.APP_PASSWORD!));
  await call("POST", "/api/auth/logout", phone);
  assert.deepEqual(devices(), ["phone-handle-0123456789"]);
});

const at = (ip: string, pw: string) => ({ ...basic(pw), "cf-connecting-ip": ip });

test("ten wrong passwords, then even the right one waits, from that address only", async () => {
  const session = await token();
  for (let i = 0; i < 10; i++) assert.equal((await call("GET", "/api/me", at("203.0.113.1", `guess-${i}`))).status, 401);
  const res = await call("GET", "/api/me", at("203.0.113.1", env.APP_PASSWORD!));
  assert.equal(res.status, 429);
  assert.equal(((await res.json()) as { error: string }).error, "Too many wrong passwords. Try again in a minute.");
  // The web page's form is the same door.
  const form = { "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": "203.0.113.1" };
  assert.equal((await call("POST", "/login", form, `password=${env.APP_PASSWORD}`)).status, 429);
  assert.equal((await call("GET", "/api/me", at("203.0.113.2", env.APP_PASSWORD!))).status, 200);
  assert.equal((await call("GET", "/api/me", { ...session, "cf-connecting-ip": "203.0.113.1" })).status, 200);
});

test("the wait ends after a minute", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  for (let i = 0; i < 10; i++) await call("GET", "/api/me", at("203.0.113.3", `guess-${i}`));
  assert.equal((await call("GET", "/api/me", at("203.0.113.3", env.APP_PASSWORD!))).status, 429);
  t.mock.timers.tick(61_000);
  assert.equal((await call("GET", "/api/me", at("203.0.113.3", env.APP_PASSWORD!))).status, 200);
});

test("an app repeating one old password doesn't hold up the others at home", async () => {
  for (let i = 0; i < 50; i++) assert.equal((await call("GET", "/api/me", at("203.0.113.4", "last-years-password"))).status, 401);
  assert.equal((await call("GET", "/api/me", at("203.0.113.4", env.APP_PASSWORD!))).status, 200);
});

test("Cloudflare's count is used where there is one", async () => {
  const limited = { ...env, LOGIN_LIMIT: { limit: async () => ({ success: false }) } } as Env;
  assert.equal((await call("GET", "/api/me", at("203.0.113.5", "guess"), undefined, limited)).status, 401);
  assert.equal((await call("GET", "/api/me", at("203.0.113.5", env.APP_PASSWORD!), undefined, limited)).status, 429);
});

test("the sign-in page doesn't check a password sent as basic auth", async () => {
  assert.equal((await call("GET", "/login", basic(env.APP_PASSWORD!))).status, 200);
});

test("IPv6 addresses count by network", () => {
  assert.equal(addressKey("2001:db8:1:2:aaaa::1"), addressKey("2001:db8:1:2:bbbb:0:0:9"));
  assert.notEqual(addressKey("2001:db8:1:2::1"), addressKey("2001:db8:1:3::1"));
  assert.equal(addressKey("2001:db8::1"), "2001:db8:0:0");
  assert.equal(addressKey("203.0.113.9"), "203.0.113.9");
  assert.equal(addressKey(null), "local");
});
