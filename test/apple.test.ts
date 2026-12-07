// Sign in with Apple: the token checks, and joining with an invite.
import assert from "node:assert/strict";
import { test, before, beforeEach } from "node:test";
import { d1, ctx } from "./helpers/d1.ts";
import { app } from "../src/worker/api.ts";
import { prepare } from "../src/worker/settings.ts";
import { forgetAppleKeys, sha256Hex, verifyAppleToken } from "../src/worker/apple.ts";
import { addPerson, createInvite, disablePerson, getPerson } from "../src/worker/people.ts";
import type { Env } from "../src/worker/env.ts";

const { db } = d1();
const env = { DB: db, APP_PASSWORD: "owner-test-password", OWNER_NAME: "Sam" } as unknown as Env;
const AUD = "dev.linger.inbound";

const pair = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
const stranger = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
let keyFetches = 0;

globalThis.fetch = (async (input: RequestInfo | URL) => {
  if (String(input) === "https://appleid.apple.com/auth/keys") {
    keyFetches++;
    return Response.json({ keys: [jwk] });
  }
  return new Response("offline", { status: 503 });
}) as typeof fetch;

const enc = (o: unknown) => Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString("base64url");
async function token(claims: Record<string, unknown>, opts: { kid?: string; key?: CryptoKey; alg?: string } = {}) {
  const h = enc({ alg: opts.alg ?? "RS256", kid: opts.kid ?? "k1" });
  const p = enc(claims);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", opts.key ?? pair.privateKey, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${Buffer.from(sig).toString("base64url")}`;
}
const NONCE = "raw-nonce-from-the-app";
const good = async (over: Record<string, unknown> = {}) =>
  token({ iss: "https://appleid.apple.com", aud: AUD, exp: Math.floor(Date.now() / 1000) + 600, sub: "000123.apple.subject", nonce: await sha256Hex(NONCE), ...over });

before(async () => {
  await prepare(env);
});
beforeEach(() => forgetAppleKeys());

test("a good token gives the Apple ID; keys are fetched once and cached", async () => {
  keyFetches = 0;
  assert.equal((await verifyAppleToken(await good(), NONCE, [AUD])).sub, "000123.apple.subject");
  await verifyAppleToken(await good(), NONCE, [AUD]);
  assert.equal(keyFetches, 1);
});

test("bad tokens are refused", async () => {
  const bad: [string, Promise<string>, string?][] = [
    ["wrong issuer", good({ iss: "https://example.com" })],
    ["wrong audience", good({ aud: "com.example.other" })],
    ["expired", good({ exp: Math.floor(Date.now() / 1000) - 10 })],
    ["wrong nonce", good({ nonce: await sha256Hex("someone else's") })],
    ["no subject", good({ sub: "" })],
    ["signed by someone else", token({ iss: "https://appleid.apple.com", aud: AUD, exp: 9e9, sub: "x", nonce: await sha256Hex(NONCE) }, { key: stranger.privateKey })],
    ["unknown key", token({ iss: "https://appleid.apple.com", aud: AUD, exp: 9e9, sub: "x", nonce: await sha256Hex(NONCE) }, { kid: "k9" })],
    ["no algorithm games", token({ iss: "https://appleid.apple.com", aud: AUD, exp: 9e9, sub: "x" }, { alg: "none" })],
    ["the raw nonce in the token instead of its hash", good({ nonce: NONCE })],
  ];
  for (const [why, t] of bad) await assert.rejects(verifyAppleToken(await t, NONCE, [AUD]), undefined, why);
  await assert.rejects(verifyAppleToken("garbage", NONCE, [AUD]));
  // A token is sent with the nonce the app made; another nonce fails.
  await assert.rejects(verifyAppleToken(await good(), "other", [AUD]));
});

async function signIn(body: Record<string, unknown>) {
  const c = ctx();
  const res = await app.request("/api/auth/apple", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, env, c.ctx);
  const out = { status: res.status, body: (await res.json()) as Record<string, unknown> };
  await c.settle();
  return out;
}
async function me(tokenValue: string) {
  const c = ctx();
  const res = await app.request("/api/me", { headers: { Authorization: "Bearer " + tokenValue } }, env, c.ctx);
  await c.settle();
  return res.status === 200 ? ((await res.json()) as { id: number; name: string }) : res.status;
}

test("joining: the invite ties the Apple ID to the person, once", async () => {
  const p = await addPerson(db, "Jordan", "track.example.com");
  const { code } = await createInvite(db, p.id);
  const sub = "001.jordan";

  const peek = await app.request("/api/auth/invite?code=" + code, {}, env, ctx().ctx);
  assert.deepEqual(await peek.json(), { name: "Jordan", owner_name: "Sam" });

  assert.equal((await signIn({ identity_token: await good({ sub }), nonce: NONCE })).status, 403, "no invite, no account");
  const first = await signIn({ identity_token: await good({ sub }), nonce: NONCE, code, label: "iPhone" });
  assert.equal(first.status, 200);
  assert.equal(((await me(first.body.token as string)) as { id: number }).id, p.id);
  assert.equal((await getPerson(db, p.id))!.apple_sub, sub);

  // Later: no code needed. Opening the used link again still works for them.
  assert.equal((await signIn({ identity_token: await good({ sub }), nonce: NONCE })).status, 200);
  assert.equal((await signIn({ identity_token: await good({ sub }), nonce: NONCE, code })).status, 200);
  // The used code doesn't let a different Apple ID in.
  assert.equal((await signIn({ identity_token: await good({ sub: "002.someone" }), nonce: NONCE, code })).status, 403);
  assert.equal((await app.request("/api/auth/invite?code=" + code, {}, env, ctx().ctx)).status, 404);
});

test("an Apple ID can't sign in as two people; a new invite moves someone to a new Apple ID", async () => {
  const a = await addPerson(db, "Alex", null);
  const b = await addPerson(db, "Blake", null);
  assert.equal((await signIn({ identity_token: await good({ sub: "003.alex" }), nonce: NONCE, code: (await createInvite(db, a.id)).code })).status, 200);
  const taken = await signIn({ identity_token: await good({ sub: "003.alex" }), nonce: NONCE, code: (await createInvite(db, b.id)).code });
  assert.equal(taken.status, 409);
  assert.equal((await getPerson(db, b.id))!.apple_sub, null);

  assert.equal((await signIn({ identity_token: await good({ sub: "004.alex-new" }), nonce: NONCE, code: (await createInvite(db, a.id)).code })).status, 200);
  assert.equal((await getPerson(db, a.id))!.apple_sub, "004.alex-new");
  assert.equal((await signIn({ identity_token: await good({ sub: "003.alex" }), nonce: NONCE })).status, 403, "the old Apple ID is no longer anyone");
});

test("removed people can't sign in with Apple", async () => {
  const p = await addPerson(db, "Riley", null);
  const ok = await signIn({ identity_token: await good({ sub: "005.riley" }), nonce: NONCE, code: (await createInvite(db, p.id)).code });
  await disablePerson(db, p.id);
  assert.equal(await me(ok.body.token as string), 401);
  const again = await signIn({ identity_token: await good({ sub: "005.riley" }), nonce: NONCE });
  assert.equal(again.status, 403);
  assert.match(String(again.body.error), /removed/);
});

test("a bad token is a 401 with no detail", async () => {
  const r = await signIn({ identity_token: await good({ aud: "com.example.other" }), nonce: NONCE });
  assert.equal(r.status, 401);
  assert.equal((await signIn({ nonce: NONCE })).status, 400);
});
