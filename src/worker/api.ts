import { Hono, type Context } from "hono";
import { detectCarriers, normalizeTrackingNumber, type CarrierId } from "../carriers/index.ts";
import { passesChecksum } from "../carriers/checksum.ts";
import {
  createShipment,
  deleteShipment,
  findByTracking,
  getEvents,
  getSourceEmail,
  dashboardStats,
  historyStats,
  amazonQueue,
  pendingGmailConfirmation,
  applyClientUpdate,
  applyWebRead,
  recordWebError,
  webQueue,
  claimWebItems,
  getClientState,
  setClientState,
  getShipment,
  insertImported,
  listShipments,
  aiSpend,
  packagesWithErrors,
  recentEmails,
  updateShipment,
  lastEmailFrom,
  serviceProblems,
  OWNER,
  asUid,
  type EditableField,
  type Uid,
} from "./db.ts";
import { SeventeenTrackError, seventeenTrackFrom } from "../carriers/seventeentrack.ts";
import { analyzeEmail, ingestEmail, parseRawEmail } from "./email.ts";
import type { Env } from "./env.ts";
import { parseDeliveriesExport } from "../ingest/deliveries-import.ts";
import { parseClientUpdate } from "./client-update.ts";
import { parseWebPage, readWebPage } from "../carriers/web-read.ts";
import { lookupImportedOnce, pickupRule, pollDue, pollOne } from "./poll.ts";
import { PAGE } from "./ui.ts";
import { trackingNote } from "./tracking-note.ts";
import { detectService } from "./notify-core.ts";
import { basicPassword, bearerToken, clearedCookie, gmailToken, gmailTokenMatches, isSignedIn, loginPage, passwordMatches, sessionCookie } from "./auth.ts";
import {
  addPerson,
  createInvite,
  disablePerson,
  endSession,
  endSessionByHash,
  fillAddresses,
  getPerson,
  listPeople,
  listSessions,
  inviteInfo,
  linkApple,
  PeopleError,
  personByAppleSub,
  personByPassword,
  personBySession,
  redeemInvite,
  renamePerson,
  restorePerson,
  setPassword,
  startSession,
  touchPerson,
} from "./people.ts";
import { GMAIL_SCRIPT_SENDER, gmailScript } from "./gmail-script.ts";
import { AppleError, DEFAULT_AUDIENCE, verifyAppleToken } from "./apple.ts";
import serverVersion from "../../server-version.json";
import { describeSettings, saveSettings, SettingsError, withSettings } from "./settings.ts";
import { deviceCount, markSeen, notifyChanges, ownsDevice, parsePrefs, relayUrl, removeDevice, saveDevice, sendOne } from "./notify.ts";

const CARRIERS: CarrierId[] = ["ups", "fedex", "usps"];

/**
 * `uid` is the signed-in person; after sign-in, `c.env` carries their settings. `session` is the
 * hash of the session token they signed in with, if any.
 */
type AppEnv = { Bindings: Env; Variables: { uid: Uid; session?: string } };
export const app = new Hono<AppEnv>();

app.get("/health", (c) => c.text("ok"));

// The web page's own sign-in. The apps never come here: they send the password on every request.
app.get("/login", async (c) => {
  if (c.env.APP_PASSWORD && (await isSignedIn(c.req.raw, c.env.APP_PASSWORD))) return c.redirect("/");
  return c.html(loginPage(), 200, { "Cache-Control": "no-store" });
});

app.post("/login", async (c) => {
  if (!c.env.APP_PASSWORD) return c.text("APP_PASSWORD is not configured", 503);
  const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const given = typeof form.password === "string" ? form.password : "";
  if (!passwordMatches(given, c.env.APP_PASSWORD)) {
    // A moment's pause makes guessing slow.
    await new Promise((r) => setTimeout(r, 600));
    return c.html(loginPage("That password didn't work."), 401, { "Cache-Control": "no-store" });
  }
  c.header("Set-Cookie", await sessionCookie(c.env.APP_PASSWORD, c.req.url));
  return c.redirect("/", 303);
});

app.post("/logout", (c) => {
  c.header("Set-Cookie", clearedCookie(c.req.url));
  return c.redirect("/login", 303);
});

/**
 * The Gmail script sends each new shipping email here, raw, with its send-only key. It can't
 * read anything back. The same email twice (forwarding also on, a retry) is read once.
 * The key names whose script it is: the owner's is bare, anyone else's is `<id>.<key>`.
 */
app.post("/api/gmail", async (c) => {
  if (!c.env.APP_PASSWORD) return c.text("APP_PASSWORD is not configured", 503);
  const given = c.req.header("x-inbound-key") ?? "";
  const m = /^(\d+)\.(.+)$/.exec(given);
  const uid = m ? asUid(Number(m[1])) : OWNER;
  const person = m ? await getPerson(c.env.DB, uid) : null;
  const ok = m ? !!person && !person.disabled_at && (await gmailTokenMatches(m[2]!, c.env.APP_PASSWORD, uid)) : await gmailTokenMatches(given, c.env.APP_PASSWORD);
  if (!ok) return c.json({ error: "wrong key; copy the script from Settings again" }, 401);
  const raw = await c.req.text();
  if (!raw.trim()) return c.json({ error: "send the raw email as the request body" }, 400);
  const env = await withSettings(c.env, uid);
  const email = await parseRawEmail(raw, GMAIL_SCRIPT_SENDER, env.INGEST_ADDRESS ?? GMAIL_SCRIPT_SENDER);
  const r = await ingestEmail(env, uid, email, { skipSenderCheck: true, dedupe: true });
  if (r.outcome === "created" || r.outcome === "updated") c.executionCtx.waitUntil(notifyChanges(env).catch((e) => console.error("notify", e)));
  return c.json({ outcome: r.outcome });
});

// ---- Joining and Sign in with Apple (before signing in) ----

/** What the join screen shows for an invite: whose server it is and who it's for. Doesn't use it up. */
app.get("/api/auth/invite", async (c) => {
  const p = await inviteInfo(c.env.DB, c.req.query("code") ?? "");
  if (!p) return c.json({ error: "This invite has expired or been used. Ask for a new one." }, 404);
  const owner = await withSettings(c.env, OWNER);
  return c.json({ name: p.name, owner_name: owner.OWNER_NAME ?? null });
});

/**
 * Signs in with Apple's identity token and returns a session token. The first time, the
 * request carries an invite code, which ties the Apple ID to the person it was made for.
 */
app.post("/api/auth/apple", async (c) => {
  const b = await c.req.json<{ identity_token?: unknown; nonce?: unknown; code?: unknown; label?: unknown }>().catch(() => ({}) as Record<string, unknown>);
  if (typeof b.identity_token !== "string" || typeof b.nonce !== "string") return c.json({ error: "Expected identity_token and nonce." }, 400);
  const audiences = (c.env.APPLE_AUDIENCE ?? DEFAULT_AUDIENCE).split(",").map((s) => s.trim()).filter(Boolean);
  let sub: string;
  try {
    sub = (await verifyAppleToken(b.identity_token, b.nonce, audiences)).sub;
  } catch (e) {
    if (!(e instanceof AppleError)) throw e;
    console.warn("apple sign-in", e.message);
    return c.json({ error: "Sign in with Apple didn't work. Try again." }, 401);
  }
  const code = typeof b.code === "string" ? b.code.trim() : "";
  const expired = () => c.json({ error: "This invite has expired or been used. Ask for a new one." }, 403);
  let person = await personByAppleSub(c.env.DB, sub);
  const invited = code ? await inviteInfo(c.env.DB, code) : null;
  if (invited) {
    // The invite says who this Apple ID is now: a first sign-in, or someone moving to a new Apple ID.
    if (person?.id !== invited.id) {
      try {
        await linkApple(c.env.DB, invited.id, sub);
      } catch (e) {
        if (e instanceof PeopleError) return c.json({ error: e.message }, 409);
        throw e;
      }
    }
    if ((await redeemInvite(c.env.DB, code)) !== invited.id) return expired();
    person = { ...invited, apple_sub: sub };
  } else if (code && (!person || person.disabled_at)) {
    // A used invite is fine for someone already in (they opened the link again).
    return expired();
  }
  if (!person) return c.json({ error: "Ask the server's owner for an invite." }, 403);
  if (person.disabled_at) return c.json({ error: "You've been removed from this server." }, 403);
  const token = await startSession(c.env.DB, person.id, typeof b.label === "string" ? b.label : null);
  return c.json({ token, id: person.id, name: person.name, is_owner: !!person.is_owner });
});

/**
 * Who's asking. The owner: the server password (basic auth, any username) or the web page's
 * cookie. Anyone else: a session token (Bearer), or a password the server generated for them.
 */
async function signedIn(req: Request, env: Env): Promise<{ uid: Uid; session?: string } | null> {
  if (await isSignedIn(req, env.APP_PASSWORD!)) return { uid: OWNER };
  const token = bearerToken(req);
  if (token) {
    const s = await personBySession(env.DB, token);
    return s ? { uid: s.uid, session: s.hash } : null;
  }
  const given = basicPassword(req);
  const uid = given ? await personByPassword(env.DB, given) : null;
  return uid ? { uid } : null;
}

// Everything else needs signing in.
app.use("*", async (c, next) => {
  if (!c.env.APP_PASSWORD) return c.text("APP_PASSWORD is not configured", 503);
  const who = await signedIn(c.req.raw, c.env);
  if (who) {
    c.set("uid", who.uid);
    if (who.session) c.set("session", who.session);
    c.env = await withSettings(c.env, who.uid);
    if (who.uid !== OWNER) c.executionCtx.waitUntil(touchPerson(c.env.DB, who.uid).catch(() => {}));
    return next();
  }
  // A browser opening a page goes to the sign-in page; API callers get a plain 401 (no
  // WWW-Authenticate, so a browser never shows its own password prompt).
  if (c.req.method === "GET" && !c.req.path.startsWith("/api/")) return c.redirect("/login");
  return c.json({ error: "Sign in first" }, 401);
});

// no-cache: always revalidate, so a deploy shows up on the next load. The web page is the owner's.
app.get("/", (c) => (c.var.uid === OWNER ? c.html(PAGE, 200, { "Cache-Control": "no-cache" }) : c.text("Use the Inbound app.", 404)));

// ---- Who's signed in, and their devices ----

app.get("/api/me", async (c) => {
  const p = await getPerson(c.env.DB, c.var.uid);
  return c.json({ id: c.var.uid, name: c.var.uid === OWNER ? (c.env.OWNER_NAME ?? p?.name ?? "") : (p?.name ?? ""), is_owner: c.var.uid === OWNER, ingest_address: c.env.INGEST_ADDRESS ?? null });
});

/** A session token for this device, from whatever it signed in with. */
app.post("/api/auth/token", async (c) => {
  const b = await c.req.json<{ label?: unknown }>().catch(() => ({}) as { label?: unknown });
  return c.json({ token: await startSession(c.env.DB, c.var.uid, typeof b.label === "string" ? b.label : null) });
});
// `current` marks the one this request came from.
app.get("/api/auth/sessions", async (c) => c.json((await listSessions(c.env.DB, c.var.uid)).map((s) => ({ ...s, current: !!c.var.session && c.var.session.startsWith(s.id) }))));
app.delete("/api/auth/sessions/:id", async (c) => (await endSession(c.env.DB, c.var.uid, c.req.param("id")) ? c.body(null, 204) : c.json({ error: "not found" }, 404)));
/** Signs this device out (its session token stops working). */
app.post("/api/auth/logout", async (c) => {
  const hash = c.var.session;
  if (hash) await endSessionByHash(c.env.DB, c.var.uid, hash);
  return c.json({ ok: true });
});

// ---- People on this server: the owner's ----

/** The owner's email domain, for new people's forwarding addresses. */
async function emailDomain(env: Env): Promise<string | null> {
  const a = (await withSettings(env, OWNER)).INGEST_ADDRESS;
  return a?.includes("@") ? a.split("@")[1]!.toLowerCase() : null;
}

const peopleView = (p: Awaited<ReturnType<typeof listPeople>>[number]) => {
  const removeAt = p.disabled_at ? new Date(Date.parse(p.disabled_at) + 30 * 86_400_000).toISOString() : null;
  return {
    id: p.id, name: p.name, is_owner: !!p.is_owner, ingest_address: p.ingest_address, created_at: p.created_at,
    disabled_at: p.disabled_at, delete_after: removeAt, last_seen_at: p.last_seen_at,
    signs_in_with_apple: !!p.apple_sub, has_password: !!p.password_hash, packages: p.packages, month_usd: p.month_usd,
  };
};

app.use("/api/users/*", async (c, next) => (c.var.uid === OWNER ? next() : c.json({ error: "not found" }, 404)));
app.use("/api/users", async (c, next) => (c.var.uid === OWNER ? next() : c.json({ error: "not found" }, 404)));

app.get("/api/users", async (c) => {
  // The owner's name and address live in their settings, not their users row.
  const people = (await listPeople(c.env.DB)).map((p) => (p.is_owner ? { ...p, name: c.env.OWNER_NAME ?? p.name, ingest_address: c.env.INGEST_ADDRESS ?? null } : p));
  return c.json(people.map(peopleView));
});

app.post("/api/users", async (c) => {
  const b = await c.req.json<{ name?: unknown }>().catch(() => ({}) as { name?: unknown });
  try {
    const p = await addPerson(c.env.DB, typeof b.name === "string" ? b.name : "", await emailDomain(c.env));
    return c.json(peopleView({ ...p, packages: 0, month_usd: 0 }), 201);
  } catch (e) {
    if (e instanceof PeopleError) return c.json({ error: e.message }, 400);
    throw e;
  }
});

type Person = NonNullable<Awaited<ReturnType<typeof getPerson>>>;

/** A /api/users/:id route: finds the person (404 if there's none) and turns a PeopleError into a 400. */
const peopleRoute = (fn: (c: Context<AppEnv>, p: Person) => Promise<Response>) =>
  async (c: Context<AppEnv>) => {
    const id = Number(c.req.param("id"));
    const p = Number.isInteger(id) && id > 0 ? await getPerson(c.env.DB, asUid(id)) : null;
    if (!p) return c.json({ error: "not found" }, 404);
    try {
      return await fn(c, p);
    } catch (e) {
      if (e instanceof PeopleError) return c.json({ error: e.message }, 400);
      throw e;
    }
  };

app.patch("/api/users/:id", peopleRoute(async (c, p) => {
  const b = await c.req.json<{ name?: unknown }>().catch(() => ({}) as { name?: unknown });
  if (typeof b.name === "string") await renamePerson(c.env.DB, p.id, b.name);
  return c.json(peopleView({ ...(await getPerson(c.env.DB, p.id))!, packages: 0, month_usd: 0 }));
}));

/** A new generated password (shown once), or `{ on: false }` to take it away. */
app.post("/api/users/:id/password", peopleRoute(async (c, p) => {
  const b = await c.req.json<{ on?: unknown }>().catch(() => ({}) as { on?: unknown });
  return c.json({ password: await setPassword(c.env.DB, p.id, b.on !== false) });
}));

/** A one-time code (and a link the app opens) for someone's first sign-in. */
app.post("/api/users/:id/invite", peopleRoute(async (c, p) => {
  if (p.disabled_at) return c.json({ error: "Restore them first." }, 400);
  const { code, expires_at } = await createInvite(c.env.DB, p.id);
  const server = new URL(c.req.url).origin;
  return c.json({ code, expires_at, link: `inbound://join?server=${encodeURIComponent(server)}&code=${code}` });
}));

/** Removes someone: disabled now, deleted after 30 days unless restored. */
app.post("/api/users/:id/remove", peopleRoute(async (c, p) => {
  await disablePerson(c.env.DB, p.id);
  return c.json({ ok: true });
}));

app.post("/api/users/:id/restore", peopleRoute(async (c, p) => {
  await restorePerson(c.env.DB, p.id);
  return c.json({ ok: true });
}));

app.get("/api/shipments", async (c) => {
  return c.json(await listShipments(c.env.DB, c.var.uid, { archived: c.req.query("archived") === "1" }));
});

app.get("/api/shipments/:id", async (c) => {
  const uid = c.var.uid;
  let s = await getShipment(c.env.DB, uid, c.req.param("id"));
  if (!s) return c.json({ error: "not found" }, 404);
  // Imported history is looked up once, when first opened, never on a schedule.
  if (await lookupImportedOnce(c.env.DB, c.env, s)) s = (await getShipment(c.env.DB, uid, s.id))!;
  return c.json({
    ...s,
    tracking: trackingNote(s),
    events: await getEvents(c.env.DB, s.id, c.env.TIMEZONE),
    source_email: await getSourceEmail(c.env.DB, uid, s.source_email_id),
  });
});

// Live carrier hint for the add form: candidates by number shape, and which one
// (if any) the check digit confirms.
app.get("/api/detect", (c) => {
  const number = normalizeTrackingNumber(c.req.query("n") ?? "");
  const carriers = number ? detectCarriers(number) : [];
  const verified = carriers.find((k) => passesChecksum(k, number)) ?? null;
  return c.json({ number, carriers, verified });
});

app.post("/api/shipments", async (c) => {
  const body = await c.req.json<Record<string, string | undefined>>();
  const number = body.tracking_number ? normalizeTrackingNumber(body.tracking_number) : undefined;
  // "other": a carrier Inbound can't track (DHL…). It's kept as entered and followed by hand.
  const other = body.carrier === "other";
  let carrier = other ? undefined : (body.carrier as CarrierId | undefined);
  if (carrier && !CARRIERS.includes(carrier)) return c.json({ error: "unknown carrier" }, 400);
  if (number && !carrier && !other) {
    const candidates = detectCarriers(number);
    carrier = candidates.find((k) => passesChecksum(k, number)) ?? candidates[0];
  }
  if (number) {
    const existing = await findByTracking(c.env.DB, c.var.uid, number);
    if (existing) return c.json({ error: `You're already tracking that number as "${existing.title}".`, shipment: existing }, 409);
  }
  if (!number && !body.title) return c.json({ error: "tracking_number or title required" }, 400);

  const s = await createShipment(c.env.DB, c.var.uid, {
    title: body.title?.trim() || number || "Package",
    carrier: carrier ?? null,
    carrierName: other ? body.carrier_name?.trim() || null : null,
    trackingNumber: number ?? null,
    direction: body.direction === "outbound" ? "outbound" : "inbound",
    category: (body.category as never) ?? null,
    merchant: body.merchant ?? null,
    counterparty: body.counterparty ?? null,
    etaDate: body.eta_date ?? null,
    etaSource: body.eta_date ? "manual" : null,
    createdVia: "app",
  });
  const poll = s.carrier && s.tracking_number ? await pollOne(c.env.DB, c.env, s) : undefined;
  return c.json({ shipment: await getShipment(c.env.DB, c.var.uid, s.id), poll }, 201);
});

app.patch("/api/shipments/:id", async (c) => {
  const uid = c.var.uid;
  const patch = await c.req.json<Partial<Record<EditableField, string | number | null>>>();
  if (patch.tracking_number) {
    patch.tracking_number = normalizeTrackingNumber(String(patch.tracking_number));
    // One package per number, as when adding.
    const other = await findByTracking(c.env.DB, uid, patch.tracking_number);
    if (other && other.id !== c.req.param("id")) {
      return c.json({ error: `You're already tracking that number as "${other.title}".`, shipment: other }, 409);
    }
  }
  // "other" (or no carrier) stops tracking; a real carrier clears the other carrier's name.
  if (patch.carrier === "other" || patch.carrier === "") patch.carrier = null;
  if (patch.carrier !== undefined && patch.carrier !== null) {
    if (!CARRIERS.includes(patch.carrier as CarrierId)) return c.json({ error: "unknown carrier" }, 400);
    patch.carrier_name = null;
  }
  if (patch.carrier === null) patch.next_poll_at = null;
  if (typeof patch.carrier_name === "string") patch.carrier_name = patch.carrier_name.trim() || null;
  if (patch.eta_date !== undefined) patch.eta_source = patch.eta_date ? "manual" : null;
  // A title you typed is yours: app updates (Amazon item names) won't replace it.
  if (patch.title !== undefined) patch.title_locked = 1;
  // Any edit means you've looked at it: the "review" tag goes (the apps don't send this field).
  if (patch.needs_review === undefined) patch.needs_review = 0;
  // A new number or carrier starts tracking over: check it now, through the usual carrier → 17TRACK → apps order.
  // (The edit forms send every field, so only a real change counts.)
  const before = await getShipment(c.env.DB, uid, c.req.param("id"));
  if (!before) return c.json({ error: "not found" }, 404);
  const retrack =
    ((!!patch.tracking_number && patch.tracking_number !== before.tracking_number) ||
      (patch.carrier !== undefined && patch.carrier !== null && patch.carrier !== before.carrier));
  if (retrack) patch.next_poll_at = new Date().toISOString();
  let s = await updateShipment(c.env.DB, uid, before.id, patch);
  if (s && retrack && s.carrier && s.tracking_number && !s.archived_at) {
    await pollOne(c.env.DB, c.env, s);
    s = await getShipment(c.env.DB, uid, s.id);
  }
  // Your own edit (a new date, say) isn't news to send you.
  if (s) await markSeen(c.env.DB, uid, s.id);
  return s ? c.json(s) : c.json({ error: "not found" }, 404);
});

// Body: a Junecloud Deliveries export (.deliveries). Re-importing the same file is safe.
app.post("/api/import", async (c) => {
  let report;
  try {
    report = parseDeliveriesExport(JSON.parse(await c.req.text()));
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : "invalid file" }, 400);
  }
  const rows = report.rows;
  const summary = {
    total: rows.length,
    left_out: report.skipped,
    archived: rows.filter((r) => r.archived).length,
    delivered: rows.filter((r) => r.status === "delivered").length,
  };
  if (c.req.query("dry_run") === "1") return c.json({ ...summary, dry_run: true, rows: rows.slice(0, 50) });
  const { inserted, polling } = await insertImported(c.env.DB, c.var.uid, rows);
  return c.json({ ...summary, imported: inserted, skipped: rows.length - inserted, polling });
});

app.post("/api/shipments/:id/delivered", async (c) => {
  const s = await updateShipment(c.env.DB, c.var.uid, c.req.param("id"), {
    status: "delivered",
    status_text: "Marked delivered",
    delivered_at: new Date().toISOString(),
    next_poll_at: null,
    // Marking it by hand means it's done: straight to the Archive tab.
    archived_at: new Date().toISOString(),
  });
  return s ? c.json(s) : c.json({ error: "not found" }, 404);
});

app.post("/api/shipments/:id/archive", async (c) => {
  const s = await updateShipment(c.env.DB, c.var.uid, c.req.param("id"), { archived_at: new Date().toISOString(), next_poll_at: null });
  return s ? c.json(s) : c.json({ error: "not found" }, 404);
});

app.post("/api/shipments/:id/refresh", async (c) => {
  const s = await getShipment(c.env.DB, c.var.uid, c.req.param("id"));
  if (!s) return c.json({ error: "not found" }, 404);
  const out = await pollOne(c.env.DB, c.env, s);
  c.executionCtx.waitUntil(notifyChanges(c.env).catch((e) => console.error("notify", e)));
  return c.json(out);
});

app.delete("/api/shipments/:id", async (c) => {
  await deleteShipment(c.env.DB, c.var.uid, c.req.param("id"));
  return c.body(null, 204);
});

// Runs everyone's due lookups, like the cron: the owner's tool, for testing.
app.post("/api/poll", async (c) => {
  if (c.var.uid !== OWNER) return c.json({ error: "not found" }, 404);
  return c.json(await pollDue(c.env.DB, (uid) => withSettings(c.env, uid)));
});

app.get("/api/history", async (c) => c.json(await historyStats(c.env.DB, c.var.uid)));
app.get("/api/dashboard", async (c) => {
  const [stats, amazon] = await Promise.all([dashboardStats(c.env.DB, c.var.uid), getClientState(c.env.DB, c.var.uid, "amazon")]);
  return c.json({ ...stats, amazon });
});

// ---- Native apps: Amazon order pages are read on the device, never by this server. ----

/** What the app should check, plus the last sign-in state it reported. */
app.get("/api/client/amazon/queue", async (c) => {
  const [items, state] = await Promise.all([amazonQueue(c.env.DB, c.var.uid), getClientState(c.env.DB, c.var.uid, "amazon")]);
  return c.json({ state, items });
});

/** The app's Amazon session: signed_in, signed_out (needs you to sign in) or challenge (a bot check). */
app.post("/api/client/amazon/state", async (c) => {
  const b = await c.req.json<{ state?: string; detail?: string }>().catch(() => ({}) as { state?: string; detail?: string });
  if (!b.state || !["signed_in", "signed_out", "challenge"].includes(b.state)) return c.json({ error: "state must be signed_in, signed_out or challenge" }, 400);
  await setClientState(c.env.DB, c.var.uid, "amazon", b.state, typeof b.detail === "string" ? b.detail.slice(0, 300) : null);
  c.executionCtx.waitUntil(notifyChanges(c.env).catch((e) => console.error("notify", e)));
  return c.json(await getClientState(c.env.DB, c.var.uid, "amazon"));
});

/** One package's page, as the app read it (or why it couldn't). See parseClientUpdate for the fields. */
app.post("/api/shipments/:id/client-update", async (c) => {
  const uid = c.var.uid;
  const s = await getShipment(c.env.DB, uid, c.req.param("id"));
  if (!s) return c.json({ error: "not found" }, 404);
  const parsed = parseClientUpdate(await c.req.json().catch(() => null));
  if ("errors" in parsed) return c.json({ error: parsed.errors.join("; "), errors: parsed.errors }, 400);
  const u = parsed.update;
  // Being able to read any page means the session works; a sign-in or bot wall means it doesn't.
  if (u.error === "signed_out" || u.error === "challenge") await setClientState(c.env.DB, uid, u.source, u.error, null);
  else if (!u.error) await setClientState(c.env.DB, uid, u.source, "signed_in", null);
  const note = await applyClientUpdate(c.env.DB, s, u);
  // Merged into the package already tracking that number: answer with that one.
  if (note.merged) return c.json({ shipment: await getShipment(c.env.DB, uid, note.merged), ...note });
  const fresh = (await getShipment(c.env.DB, uid, s.id))!;
  // A carrier number from the page: look it up now rather than at the next cron tick.
  const poll = note.attached && fresh.carrier ? await pollOne(c.env.DB, c.env, fresh) : undefined;
  c.executionCtx.waitUntil(notifyChanges(c.env).catch((e) => console.error("notify", e)));
  return c.json({ shipment: poll ? await getShipment(c.env.DB, uid, s.id) : fresh, ...note, poll });
});
// ---- Native apps: carrier tracking pages (USPS), read on the device when the API can't. ----

/** After a robot check, the apps leave the carrier's site alone this long. */
const WEB_PAUSE_MS = 6 * 60 * 60 * 1000;
/** How long a package handed to one device is kept from the others: a full run of 6 pages takes up to about 3 minutes. */
const WEB_CLAIM_MS = 3 * 60 * 1000;

/** Packages to look up on the carrier's website now. Empty for a while after a robot check. */
app.get("/api/client/web/queue", async (c) => {
  const uid = c.var.uid;
  const state = await getClientState(c.env.DB, uid, "web");
  const pausedUntil = state?.value === "challenge" ? new Date(Date.parse(state.updated_at) + WEB_PAUSE_MS).toISOString() : null;
  if (pausedUntil && Date.parse(pausedUntil) > Date.now()) return c.json({ paused_until: pausedUntil, items: [] });
  const due = await webQueue(c.env.DB, uid, Date.now(), c.env.TIMEZONE);
  // A device reads at most 6 per run, so only those are reserved; the rest stay free for another device.
  const mine = await claimWebItems(c.env.DB, uid, due.slice(0, 6).map((d) => d.id), WEB_CLAIM_MS);
  return c.json({ paused_until: null, items: due.filter((d) => mine.has(d.id)) });
});

/**
 * One tracking page, as the app's page script found it: the scan rows and expected date as raw
 * strings. Inbound reads them here (src/carriers/web-read.ts). `stop` tells the app to end its run.
 */
app.post("/api/shipments/:id/web-read", async (c) => {
  const uid = c.var.uid;
  const s = await getShipment(c.env.DB, uid, c.req.param("id"));
  if (!s) return c.json({ error: "not found" }, 404);
  if (!s.carrier || !s.tracking_number) return c.json({ error: "no carrier number" }, 400);
  const page = parseWebPage(await c.req.json().catch(() => null));
  if (!page) return c.json({ error: "expected a JSON object" }, 400);
  const read = readWebPage(s.carrier, s.tracking_number, page);
  if ("error" in read) {
    await recordWebError(c.env.DB, s, read.error);
    if (read.error === "challenge") await setClientState(c.env.DB, uid, "web", "challenge", s.carrier);
    return c.json({ ok: false, error: read.error, stop: read.error === "challenge" });
  }
  const result = pickupRule(c.env, read.result);
  const changed = await applyWebRead(c.env.DB, s, result);
  await setClientState(c.env.DB, uid, "web", "ok", s.carrier);
  c.executionCtx.waitUntil(notifyChanges(c.env).catch((e) => console.error("notify", e)));
  return c.json({ ok: true, changed, status: result.status, status_text: result.statusText, eta_date: result.etaDate ?? null, stop: false });
});
app.get("/api/emails", async (c) => c.json(await recentEmails(c.env.DB, c.var.uid)));

/**
 * For the apps' Settings and Debug screens: which keys the server has (yes or no, never the
 * values), where to forward mail, and packages whose lookups fail.
 */
app.get("/api/status", async (c) => {
  const e = c.env;
  const uid = c.var.uid;
  const [amazon, web, problems, services, gmail] = await Promise.all([
    getClientState(e.DB, uid, "amazon"),
    getClientState(e.DB, uid, "web"),
    packagesWithErrors(e.DB, uid),
    serviceProblems(e.DB, uid),
    lastEmailFrom(e.DB, uid, GMAIL_SCRIPT_SENDER),
  ]);
  // Tracking that has stopped, worded like its notification.
  const health = services.flatMap((r) => {
    const n = detectService(r.key, r.value, r.detail, null);
    return n ? [{ title: n.title, detail: n.detail ?? "" }] : [];
  });
  return c.json({
    keys: {
      fedex: !!(e.FEDEX_CLIENT_ID && e.FEDEX_CLIENT_SECRET),
      ups: !!(e.UPS_CLIENT_ID && e.UPS_CLIENT_SECRET),
      usps: !!(e.USPS_CLIENT_ID && e.USPS_CLIENT_SECRET),
      anthropic: !!e.ANTHROPIC_API_KEY,
      seventeen_track: !!e.SEVENTEEN_TRACK_KEY,
    },
    carrier_env: e.CARRIER_ENV ?? "production",
    ingest_address: e.INGEST_ADDRESS ?? null,
    auto_archive_days: Number(e.AUTO_ARCHIVE_DAYS ?? 1),
    amazon,
    web,
    health,
    /** When the Gmail script last sent an email; null if it never has. */
    gmail_script_last: gmail,
    problems,
    push: { relay: relayUrl(e), devices: await deviceCount(e.DB, uid) },
    ai_spend: await aiSpend(e.DB, uid),
    server_version: serverVersion.version,
  });
});

/**
 * Keys and setup values the apps can change. GET says which keys are set and where ("server" =
 * a Worker secret, which the apps can't change; "app" = saved here), never the keys. PUT takes
 * any subset; see saveSettings. New keys are tried first and refused if the service says no.
 */
app.get("/api/settings", async (c) => {
  const [settings, gmail] = await Promise.all([describeSettings(c.env, c.var.uid), pendingGmailConfirmation(c.env.DB, c.var.uid)]);
  return c.json({ ...settings, gmail_confirmation: gmail });
});
app.put("/api/settings", async (c) => {
  const body = await c.req.json().catch(() => null);
  try {
    await saveSettings(c.env, c.var.uid, body);
  } catch (e) {
    if (e instanceof SettingsError) return c.json({ error: e.message, field: e.field }, e.status);
    throw e;
  }
  // A new email domain: people added before it get their forwarding addresses now.
  if (c.var.uid === OWNER && body && typeof body === "object" && "ingest_address" in body) {
    const domain = await emailDomain(c.env);
    if (domain) await fillAddresses(c.env.DB, domain);
  }
  return c.json(await describeSettings(await withSettings(c.env, c.var.uid), c.var.uid));
});

/** Remaining 17TRACK credits (each fallback registration spends one). */
app.get("/api/17track/quota", async (c) => {
  const agg = seventeenTrackFrom(c.env);
  if (!agg) return c.json({ error: "SEVENTEEN_TRACK_KEY is not configured" }, 503);
  try {
    return c.json(await agg.quota());
  } catch (err) {
    const code = err instanceof SeventeenTrackError ? err.code : undefined;
    return c.json({ error: err instanceof Error ? err.message : String(err), code }, 502);
  }
});

/** The Gmail script, filled in with this server's address and its send-only key. */
app.get("/api/gmail/script", async (c) => {
  // Each person's script has their own key, so it files mail as theirs.
  const endpoint = new URL("/api/gmail", c.req.url).toString();
  const key = c.var.uid === OWNER ? await gmailToken(c.env.APP_PASSWORD!) : `${c.var.uid}.${await gmailToken(c.env.APP_PASSWORD!, c.var.uid)}`;
  return c.text(gmailScript(endpoint, key), 200, { "Cache-Control": "no-store" });
});

/** Replays a raw .eml (RFC 822) through the ingest pipeline, skipping the sender check. */
app.post("/api/ingest", async (c) => {
  const raw = await c.req.text();
  if (!raw.trim()) return c.json({ error: "send the raw email as the request body" }, 400);
  const email = await parseRawEmail(raw, "replay@local", c.env.INGEST_ADDRESS ?? "replay@local");
  const dryRun = c.req.query("dry_run") === "1";
  if (dryRun) return c.json(await analyzeEmail(c.env, c.var.uid, email));
  return c.json(await ingestEmail(c.env, c.var.uid, email, { skipSenderCheck: true }));
});

// --- Push notifications ---

/**
 * An app turning notifications on (or changing its choices). `handle` comes from the relay's
 * /v1/register; `prefs` is { events, outgoing, combine, quiet: {start, end} | null, timeZone }.
 */
app.put("/api/devices", async (c) => {
  const b = await c.req.json<{ handle?: unknown; name?: unknown; prefs?: unknown }>().catch(() => ({}) as Record<string, unknown>);
  const prefs = parsePrefs(b.prefs);
  if (typeof b.handle !== "string" || b.handle.length < 20 || b.handle.length > 600) return c.json({ error: "handle is required" }, 400);
  if (!prefs) return c.json({ error: "prefs is required" }, 400);
  await saveDevice(c.env.DB, c.var.uid, b.handle, typeof b.name === "string" ? b.name.slice(0, 100) : null, prefs);
  return c.json({ ok: true, prefs });
});

/** Notifications turned off on that device. */
app.post("/api/devices/remove", async (c) => {
  const b = await c.req.json<{ handle?: unknown }>().catch(() => ({}) as Record<string, unknown>);
  if (typeof b.handle !== "string") return c.json({ error: "handle is required" }, 400);
  await removeDevice(c.env.DB, c.var.uid, b.handle);
  return c.json({ ok: true });
});

/** Sends one notification right away, to check the whole path works. */
app.post("/api/devices/test", async (c) => {
  const b = await c.req.json<{ handle?: unknown }>().catch(() => ({}) as Record<string, unknown>);
  if (typeof b.handle !== "string") return c.json({ error: "handle is required" }, 400);
  if (!(await ownsDevice(c.env.DB, c.var.uid, b.handle))) return c.json({ error: "This device's notifications are off or the app was reinstalled. Turn them on again." }, 410);
  const r = await sendOne(c.env, b.handle, { title: "Inbound", body: "Notifications are working.", threadId: "inbound-test" });
  if (r === "ok") return c.json({ ok: true });
  if (r === "gone") return c.json({ error: "This device's notifications are off or the app was reinstalled. Turn them on again." }, 410);
  return c.json({ error: r }, 502);
});
