// People on a shared server: invites, sign-ins, removal, forwarding addresses and shared keys.
import assert from "node:assert/strict";
import { test, before } from "node:test";
import { d1 } from "./helpers/d1.ts";
import { prepare, withSettings, saveSettings, describeSettings } from "../src/worker/settings.ts";
import { ingestEmail, recipientUser } from "../src/worker/email.ts";
import { gmailToken, gmailTokenMatches } from "../src/worker/auth.ts";
import { createShipment, dueShipments, pendingGmailConfirmation, OWNER } from "../src/worker/db.ts";
import {
  addPerson, addressSlug, createInvite, disablePerson, endSession, fillAddresses, getPerson, listSessions, personByAddress,
  personByPassword, personBySession, purgeRemoved, redeemInvite, restorePerson, setPassword, startSession, REMOVE_AFTER_DAYS,
} from "../src/worker/people.ts";
import type { Env } from "../src/worker/env.ts";

const { shim, db } = d1();
const env = {
  DB: db, APP_PASSWORD: "owner-test-password", TIMEZONE: "America/New_York",
  // The owner's keys, set as Worker secrets.
  SEVENTEEN_TRACK_KEY: "owners-17track-key", ANTHROPIC_API_KEY: "owners-claude-key",
  FEDEX_CLIENT_ID: "owners-fedex-id", FEDEX_CLIENT_SECRET: "owners-fedex-secret",
} as unknown as Env;
const DOMAIN = "track.example.com";

before(async () => {
  await prepare(env);
  shim.sqlite.exec(`INSERT INTO settings (user_id, key, value, updated_at) VALUES
    (1, 'INGEST_ADDRESS', 'owner@${DOMAIN}', '2026-12-06'), (1, 'FORWARDER', 'owner@example.com', '2026-12-06'),
    (1, 'OWNER_NAME', 'The Owner', '2026-12-06'), (1, 'PICKUP_IS_DELIVERED', '1', '2026-12-06')`);
});

test("forwarding addresses: a first name or email prefix, letters and digits only", () => {
  assert.equal(addressSlug("Jane Doe"), "jane");
  assert.equal(addressSlug("josé.garcia@example.com"), "jose");
  assert.equal(addressSlug("  Ann-Marie "), "ann");
  assert.equal(addressSlug("李"), "pkg");
  assert.equal(addressSlug("x".repeat(40)).length, 20);
});

test("a new person gets an address on the owner's domain, or one later", async () => {
  const p = await addPerson(db, "Jane Doe", DOMAIN);
  assert.match(p.ingest_address!, new RegExp(`^jane-[a-z2-9]{6}@${DOMAIN.replace(/\./g, "\\.")}$`));
  const later = await addPerson(db, "Bo", null);
  assert.equal(later.ingest_address, null);
  await fillAddresses(db, DOMAIN);
  assert.match((await getPerson(db, later.id))!.ingest_address!, /^bo-/);
  await assert.rejects(addPerson(db, "   ", DOMAIN));
});

test("email goes to whoever owns the address; unknown addresses are refused", async () => {
  const p = await addPerson(db, "Mail Person", DOMAIN);
  assert.equal(await recipientUser(env, p.ingest_address!.toUpperCase()), p.id);
  assert.equal(await recipientUser(env, `owner@${DOMAIN}`), OWNER);
  assert.equal(await recipientUser(env, `nobody-abc123@${DOMAIN}`), null);
  await disablePerson(db, p.id);
  assert.equal(await personByAddress(db, p.ingest_address!), null);
  assert.equal(await recipientUser(env, p.ingest_address!), null);
});

test("invites work once, and not after they expire or are replaced", async () => {
  const p = await addPerson(db, "Invited", DOMAIN);
  const first = await createInvite(db, p.id);
  const second = await createInvite(db, p.id);
  assert.equal(await redeemInvite(db, first.code), null, "a replaced code stops working");
  assert.equal(await redeemInvite(db, " " + second.code.toUpperCase() + " "), p.id);
  assert.equal(await redeemInvite(db, second.code), null, "used once");
  const third = await createInvite(db, p.id);
  shim.sqlite.prepare("UPDATE invites SET expires_at = '2000-01-01T00:00:00Z' WHERE user_id = ?").run(p.id);
  assert.equal(await redeemInvite(db, third.code), null, "expired");
  await assert.rejects(createInvite(db, OWNER));
});

test("sessions: a token signs in until it's signed out; only its hash is kept", async () => {
  const p = await addPerson(db, "Sessions", DOMAIN);
  const token = await startSession(db, p.id, "iPhone");
  assert.match(token, /^inb_/);
  assert.equal(shim.rows("SELECT * FROM sessions WHERE token_hash = ?", token).length, 0);
  assert.equal((await personBySession(db, token))?.uid, p.id);
  assert.equal(await personBySession(db, token + "x"), null);
  const [s] = await listSessions(db, p.id);
  assert.equal(s!.label, "iPhone");
  assert.equal(await endSession(db, OWNER, s!.id), false, "someone else can't sign it out");
  assert.equal(await endSession(db, p.id, s!.id), true);
  assert.equal(await personBySession(db, token), null);
});

test("generated passwords: shown once, sign in, can be taken away", async () => {
  const p = await addPerson(db, "Reviewer", DOMAIN);
  const pw = (await setPassword(db, p.id, true))!;
  assert.equal(pw.length, 20);
  assert.equal(await personByPassword(db, pw), p.id);
  assert.equal(await personByPassword(db, "short"), null);
  await setPassword(db, p.id, false);
  assert.equal(await personByPassword(db, pw), null);
  await assert.rejects(setPassword(db, OWNER, true));
});

test("removing someone signs them out and stops their lookups; restoring brings them back", async () => {
  const p = await addPerson(db, "Leaving", DOMAIN);
  const pw = (await setPassword(db, p.id, true))!;
  const token = await startSession(db, p.id, null);
  const invite = await createInvite(db, p.id);
  const pkg = await createShipment(db, p.id, { title: "box", carrier: "ups", trackingNumber: "1Z999AA10000000009", createdVia: "manual" });
  shim.sqlite.prepare("UPDATE shipments SET next_poll_at = '2000-01-01T00:00:00Z', aggregator = NULL WHERE id = ?").run(pkg.id);
  assert.ok((await dueShipments(db, 50)).some((s) => s.id === pkg.id));

  await disablePerson(db, p.id);
  assert.equal(await personBySession(db, token), null);
  assert.equal(await personByPassword(db, pw), null);
  assert.equal(await redeemInvite(db, invite.code), null);
  assert.ok(!(await dueShipments(db, 50)).some((s) => s.id === pkg.id), "not looked up while removed");

  await restorePerson(db, p.id);
  assert.equal(await personByPassword(db, pw), p.id);
  assert.ok((await dueShipments(db, 50)).some((s) => s.id === pkg.id), "looked up again");
  await assert.rejects(disablePerson(db, OWNER));
});

test(`removed people are deleted after ${REMOVE_AFTER_DAYS} days, and nobody else`, async () => {
  const gone = await addPerson(db, "Gone", DOMAIN);
  const recent = await addPerson(db, "Recent", DOMAIN);
  for (const p of [gone, recent]) {
    await createShipment(db, p.id, { title: "box", createdVia: "manual" });
    await startSession(db, p.id, null);
  }
  await disablePerson(db, gone.id);
  await disablePerson(db, recent.id);
  shim.sqlite.prepare("UPDATE users SET disabled_at = '2026-01-01T00:00:00Z' WHERE id = ?").run(gone.id);
  const ownerRows = shim.rows("SELECT COUNT(*) AS n FROM shipments WHERE user_id = 1")[0]!.n;
  assert.equal(await purgeRemoved(db), 1);
  assert.equal(await getPerson(db, gone.id), null);
  assert.equal(shim.rows("SELECT * FROM shipments WHERE user_id = ?", gone.id).length, 0);
  assert.ok(await getPerson(db, recent.id));
  assert.equal(shim.rows("SELECT * FROM shipments WHERE user_id = ?", recent.id).length, 1);
  assert.equal(shim.rows("SELECT COUNT(*) AS n FROM shipments WHERE user_id = 1")[0]!.n, ownerRows);
  assert.ok(await getPerson(db, OWNER));
});

test("shared keys: one switch per service; none of the owner's setup reaches anyone else", async () => {
  const p = await addPerson(db, "Friend", DOMAIN);
  let e = await withSettings(env, p.id);
  assert.equal(e.SEVENTEEN_TRACK_KEY, "owners-17track-key");
  assert.equal(e.FEDEX_CLIENT_SECRET, "owners-fedex-secret");
  assert.equal(e.INGEST_ADDRESS, p.ingest_address);
  assert.equal(e.OWNER_NAME, "Friend");
  assert.equal(e.FORWARDER, undefined);
  assert.equal(e.PICKUP_IS_DELIVERED, undefined);

  await saveSettings(env, OWNER, { share: { fedex: false, seventeen_track: false } });
  e = await withSettings(env, p.id);
  assert.equal(e.SEVENTEEN_TRACK_KEY, undefined);
  assert.equal(e.FEDEX_CLIENT_ID, undefined);
  assert.equal(e.ANTHROPIC_API_KEY, "owners-claude-key", "other services stay shared");
  assert.equal((await withSettings(env, OWNER)).SEVENTEEN_TRACK_KEY, "owners-17track-key");

  const mine = await describeSettings(env, OWNER);
  assert.equal(mine.shared!.fedex, false);
  assert.equal(mine.shared!.seventeen_track, false);
  assert.equal(mine.shared!.anthropic, true);
  const theirs = await describeSettings(env, p.id);
  assert.equal(theirs.keys.anthropic.source, "shared");
  assert.equal(theirs.keys.fedex.source, null);
  assert.ok(!JSON.stringify(theirs).includes("owners-"), "no key values in what they're shown");
  await assert.rejects(saveSettings(env, p.id, { share: { anthropic: false } }));
  await saveSettings(env, OWNER, { share: { fedex: true, seventeen_track: true } });
});

test("the Gmail script key is per person", async () => {
  const mine = await gmailToken("pw");
  const theirs = await gmailToken("pw", 7);
  assert.notEqual(mine, theirs);
  assert.ok(await gmailTokenMatches(theirs, "pw", 7));
  assert.ok(!(await gmailTokenMatches(theirs, "pw", 8)));
  assert.ok(!(await gmailTokenMatches(theirs, "pw")));
  assert.ok(await gmailTokenMatches(mine, "pw"));
});

test("Gmail's forwarding confirmation: fills in where their mail comes from, and shows until forwarding works", async () => {
  const p = await addPerson(db, "Gmail Setup", DOMAIN);
  const mail = (o: Partial<Parameters<typeof ingestEmail>[2]>) => ({
    envelopeFrom: "forwarding-noreply@google.com", to: p.ingest_address!, fromAddress: "forwarding-noreply@google.com", fromName: "Gmail Team",
    subject: "(#123456789) Gmail Forwarding Confirmation", html: "", receivedAt: new Date(),
    text: `friend@gmail.com has requested to automatically forward mail to your email address ${p.ingest_address}.\nConfirmation code: 123456789\n\nhttps://mail-settings.google.com/mail/vf-abc\n`,
    ...o,
  });
  assert.equal((await withSettings(env, p.id)).FORWARDER, undefined);
  const r = await ingestEmail(await withSettings(env, p.id), p.id, mail({}));
  assert.equal(r.outcome, "verification");
  assert.equal((await withSettings(env, p.id)).FORWARDER, "friend@gmail.com");
  const pending = await pendingGmailConfirmation(db, p.id);
  assert.equal(pending?.code, "123456789");
  assert.match(pending?.link ?? "", /^https:\/\/mail-settings\.google\.com/);
  assert.equal(await pendingGmailConfirmation(db, OWNER), null, "only theirs");

  // An address already set stays as it is.
  await saveSettings(env, p.id, { forwarder: "other@gmail.com" });
  await ingestEmail(await withSettings(env, p.id), p.id, mail({}));
  assert.equal((await withSettings(env, p.id)).FORWARDER, "other@gmail.com");

  // Forwarding works once their first real email arrives: the code stops showing.
  await new Promise((r) => setTimeout(r, 5));
  const ok = await ingestEmail(await withSettings(env, p.id), p.id, mail({ envelopeFrom: "other+caf_=x@gmail.com", fromAddress: "news@example.com", subject: "Weekly news", text: "Nothing shipped." }));
  assert.equal(ok.outcome, "ignored");
  assert.equal(await pendingGmailConfirmation(db, p.id), null);
});
