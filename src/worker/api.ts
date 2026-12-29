import { Hono, type Context } from "hono";
import type { CarrierId } from "../carriers/index.ts";
import { readPasted } from "../carriers/pasted.ts";
import { passesChecksum, trackingNumberFor } from "../carriers/checksum.ts";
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
  restartTracking,
  updateShipment,
  lastEmailFrom,
  serviceProblems,
  OWNER,
  asUid,
  type EditableField,
  type Uid,
  type Shipment,
} from "./db.ts";
import { SeventeenTrackError, seventeenTrackFrom } from "../carriers/seventeentrack.ts";
import { analyzeEmail, ingestEmail, parseRawEmail } from "./email.ts";
import type { Env } from "./env.ts";
import { parseDeliveriesExport } from "../ingest/deliveries-import.ts";
import { parseClientUpdate } from "./client-update.ts";
import { parseWebPage, readWebPage, type WebPage } from "../carriers/web-read.ts";
import { PROFILES, profileById, profileForUrl, profilesTag } from "../pages/profiles.ts";
import { amazonUpdate, amazonUpdateEmpty, parsePageReads, toWebPage } from "../pages/read.ts";
import { lookupImportedOnce, pickupRule, pollDue, pollOne } from "./poll.ts";
import { PAGE } from "./ui.ts";
import { trackingNote } from "./tracking-note.ts";
import { detectService, safeZone } from "./notify-core.ts";
import { basicPassword, bearerToken, clearedCookie, gmailToken, gmailTokenMatches, hasSessionCookie, loginPage, passwordMatches, sessionCookie } from "./auth.ts";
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
import { mustWait, WAIT_MESSAGE, wrongPassword } from "./guessing.ts";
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
  if (c.env.APP_PASSWORD && (await hasSessionCookie(c.req.raw, c.env.APP_PASSWORD))) return c.redirect("/");
  return c.html(loginPage(), 200, { "Cache-Control": "no-store" });
});

app.post("/login", async (c) => {
  if (!c.env.APP_PASSWORD) return c.text("APP_PASSWORD is not configured", 503);
  if (mustWait(c.req.raw)) return c.html(loginPage(WAIT_MESSAGE), 429, { "Cache-Control": "no-store" });
  const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const given = typeof form.password === "string" ? form.password : "";
  if (!passwordMatches(given, c.env.APP_PASSWORD)) {
    await wrongPassword(c.env, c.req.raw, given);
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
 * "wait": too many wrong passwords from there, so this one wasn't looked at.
 */
async function signedIn(req: Request, env: Env): Promise<{ uid: Uid; session?: string } | "wait" | null> {
  if (await hasSessionCookie(req, env.APP_PASSWORD!)) return { uid: OWNER };
  const token = bearerToken(req);
  if (token) {
    const s = await personBySession(env.DB, token);
    return s ? { uid: s.uid, session: s.hash } : null;
  }
  const given = basicPassword(req);
  if (!given) return null;
  if (mustWait(req)) return "wait";
  const uid = passwordMatches(given, env.APP_PASSWORD!) ? OWNER : await personByPassword(env.DB, given);
  if (uid) return { uid };
  await wrongPassword(env, req, given);
  return null;
}

// Everything else needs signing in.
app.use("*", async (c, next) => {
  if (!c.env.APP_PASSWORD) return c.text("APP_PASSWORD is not configured", 503);
  const who = await signedIn(c.req.raw, c.env);
  if (who === "wait") return c.json({ error: WAIT_MESSAGE }, 429, { "Retry-After": "60" });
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
// (if any) the check digit confirms. Takes a link to a tracking page too.
app.get("/api/detect", (c) => {
  // `n` is the only parameter, so it's everything after "n=": app builds up to 0.6 send a pasted
  // link's own "&" as it is.
  const raw = /[?&]n=(.*)$/s.exec(c.req.url)?.[1] ?? "";
  let n = raw.replace(/\+/g, " ");
  try { n = decodeURIComponent(n); } catch {}
  const { number, carriers, verified } = readPasted(n);
  return c.json({ number, carriers, verified });
});

const NO_NUMBER = "There's no tracking number in that link. Paste the number itself.";

app.post("/api/shipments", async (c) => {
  const body = await c.req.json<Record<string, string | undefined>>();
  const pasted = body.tracking_number ? readPasted(body.tracking_number) : undefined;
  if (pasted?.link && !pasted.number) return c.json({ error: NO_NUMBER }, 400);
  let number = pasted?.number || undefined;
  // "other": a carrier Inbound can't track (DHL…). It's kept as entered and followed by hand.
  const other = body.carrier === "other";
  let carrier = other ? undefined : (body.carrier as CarrierId | undefined);
  if (carrier && !CARRIERS.includes(carrier)) return c.json({ error: "unknown carrier" }, 400);
  if (pasted && !carrier && !other) carrier = pasted.verified ?? pasted.carriers[0];
  // A scanned label barcode is tracked by the number it carries.
  if (number && carrier && passesChecksum(carrier, number)) number = trackingNumberFor(carrier, number);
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
  const before = await getShipment(c.env.DB, uid, c.req.param("id"));
  if (!before) return c.json({ error: "not found" }, 404);
  if (patch.tracking_number) {
    const pasted = readPasted(String(patch.tracking_number));
    if (pasted.link && !pasted.number) return c.json({ error: NO_NUMBER }, 400);
    let number = pasted.number;
    // A link says whose number it is, unless the edit does.
    if (pasted.link && pasted.verified && patch.carrier === undefined && pasted.verified !== before.carrier) patch.carrier = pasted.verified;
    // A label barcode is tracked by the number it carries, as when adding.
    const carrier = (patch.carrier === undefined ? before.carrier : patch.carrier) as CarrierId | null;
    if (carrier && CARRIERS.includes(carrier) && passesChecksum(carrier, number)) number = trackingNumberFor(carrier, number);
    patch.tracking_number = number;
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
  const retrack =
    ((!!patch.tracking_number && patch.tracking_number !== before.tracking_number) ||
      (patch.carrier !== undefined && patch.carrier !== null && patch.carrier !== before.carrier));
  if (retrack) {
    if (patch.carrier !== null) patch.next_poll_at = new Date().toISOString();
    await restartTracking(c.env.DB, before);
  }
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

type Ctx = Context<AppEnv>;

/** How long a package handed to one device is kept from the others: a full run of 6 pages takes up to about 3 minutes. */
const WEB_CLAIM_MS = 3 * 60 * 1000;
/** After a robot check, the apps leave the carrier's site alone this long. */
const WEB_PAUSE_MS = 6 * 60 * 60 * 1000;

/** What the app should check, plus the last sign-in state it reported. Shares claims with the pages queue. */
app.get("/api/client/amazon/queue", async (c) => {
  const uid = c.var.uid;
  const [due, state] = await Promise.all([amazonQueue(c.env.DB, uid), getClientState(c.env.DB, uid, "amazon")]);
  // Apps before 0.6 read up to 8 a run; only those are reserved, so a newer device skips them meanwhile.
  const mine = await claimWebItems(c.env.DB, uid, due.slice(0, 8).map((d) => d.id), WEB_CLAIM_MS);
  await markRoute(c, "amazon/queue");
  return c.json({ state, items: due.filter((d) => mine.has(d.id)) });
});

/** The app's Amazon session: signed_in, signed_out (needs you to sign in) or challenge (a bot check). */
app.post("/api/client/amazon/state", async (c) => {
  const b = await c.req.json<{ state?: string; detail?: string }>().catch(() => ({}) as { state?: string; detail?: string });
  if (!b.state || !["signed_in", "signed_out", "challenge"].includes(b.state)) return c.json({ error: "state must be signed_in, signed_out or challenge" }, 400);
  await setClientState(c.env.DB, c.var.uid, "amazon", b.state, typeof b.detail === "string" ? b.detail.slice(0, 300) : null);
  c.executionCtx.waitUntil(notifyChanges(c.env).catch((e) => console.error("notify", e)));
  return c.json(await getClientState(c.env.DB, c.var.uid, "amazon"));
});

/** An Amazon update (as parseClientUpdate takes it), applied: the old route and the pages route share this. */
async function applyAmazon(c: Ctx, s: Shipment, body: unknown) {
  const uid = c.var.uid;
  const parsed = parseClientUpdate(body);
  if ("errors" in parsed) return { status: 400 as const, json: { error: parsed.errors.join("; "), errors: parsed.errors } };
  const u = parsed.update;
  // Being able to read any page means the session works; a sign-in or bot wall means it doesn't.
  if (u.error === "signed_out" || u.error === "challenge") await setClientState(c.env.DB, uid, u.source, u.error, null);
  else if (!u.error) await setClientState(c.env.DB, uid, u.source, "signed_in", null);
  const note = await applyClientUpdate(c.env.DB, s, u);
  // Merged into the package already tracking that number: answer with that one.
  if (note.merged) return { status: 200 as const, json: { shipment: await getShipment(c.env.DB, uid, note.merged), ...note }, update: u };
  const fresh = (await getShipment(c.env.DB, uid, s.id))!;
  // A carrier number from the page: look it up now rather than at the next cron tick.
  const poll = note.attached && fresh.carrier ? await pollOne(c.env.DB, c.env, fresh) : undefined;
  c.executionCtx.waitUntil(notifyChanges(c.env).catch((e) => console.error("notify", e)));
  return { status: 200 as const, json: { shipment: poll ? await getShipment(c.env.DB, uid, s.id) : fresh, ...note, poll }, update: u };
}

/** One package's page, as the app read it (or why it couldn't). See parseClientUpdate for the fields. */
app.post("/api/shipments/:id/client-update", async (c) => {
  const s = await getShipment(c.env.DB, c.var.uid, c.req.param("id"));
  if (!s) return c.json({ error: "not found" }, 404);
  await markRoute(c, "client-update");
  const r = await applyAmazon(c, s, await c.req.json().catch(() => null));
  return c.json(r.json, r.status);
});

// ---- Native apps: carrier tracking pages (USPS), read on the device when the API can't. ----

/** Packages due for a look on the carrier's website, reserved for this device. Empty while paused after a robot check. */
async function carrierJobs(c: Ctx, limit: number) {
  const uid = c.var.uid;
  const state = await getClientState(c.env.DB, uid, "web");
  const pausedUntil = state?.value === "challenge" ? new Date(Date.parse(state.updated_at) + WEB_PAUSE_MS).toISOString() : null;
  if (pausedUntil && Date.parse(pausedUntil) > Date.now()) return { pausedUntil, items: [] };
  const due = await webQueue(c.env.DB, uid, Date.now(), c.env.TIMEZONE);
  // Only what a device reads in one run is reserved; the rest stay free for another device.
  const mine = await claimWebItems(c.env.DB, uid, due.slice(0, limit).map((d) => d.id), WEB_CLAIM_MS);
  return { pausedUntil: null, items: due.filter((d) => mine.has(d.id)) };
}

/** Packages to look up on the carrier's website now. Empty for a while after a robot check. */
app.get("/api/client/web/queue", async (c) => {
  const q = await carrierJobs(c, 6);
  await markRoute(c, "web/queue");
  return c.json({ paused_until: q.pausedUntil, items: q.items });
});

/** A carrier page, read: the old route and the pages route share this. `stop` tells the app to end its run. */
async function applyCarrierPage(c: Ctx, s: Shipment, page: WebPage) {
  const uid = c.var.uid;
  const read = readWebPage(s.carrier as CarrierId, s.tracking_number!, page);
  if ("error" in read) {
    await recordWebError(c.env.DB, s, read.error);
    if (read.error === "challenge") await setClientState(c.env.DB, uid, "web", "challenge", s.carrier);
    return { ok: false, error: read.error, stop: read.error === "challenge" };
  }
  const result = pickupRule(c.env, read.result);
  const changed = await applyWebRead(c.env.DB, s, result);
  await setClientState(c.env.DB, uid, "web", "ok", s.carrier);
  c.executionCtx.waitUntil(notifyChanges(c.env).catch((e) => console.error("notify", e)));
  return { ok: true, changed, status: result.status, status_text: result.statusText, eta_date: result.etaDate ?? null, stop: false };
}

/**
 * One tracking page, as the app's page script found it: the scan rows and expected date as raw
 * strings. Inbound reads them here (src/carriers/web-read.ts).
 */
app.post("/api/shipments/:id/web-read", async (c) => {
  const s = await getShipment(c.env.DB, c.var.uid, c.req.param("id"));
  if (!s) return c.json({ error: "not found" }, 404);
  if (!s.carrier || !s.tracking_number) return c.json({ error: "no carrier number" }, 400);
  const page = parseWebPage(await c.req.json().catch(() => null));
  if (!page) return c.json({ error: "expected a JSON object" }, 400);
  await markRoute(c, "web-read");
  return c.json(await applyCarrierPage(c, s, page));
});

// ---- Native apps from 0.6: page profiles, one queue, one result route (docs/page-profiles.md). ----

/** Notes when an app last used a route, so the operator can tell when older apps have gone. */
async function markRoute(c: Ctx, route: string) {
  await setClientState(c.env.DB, c.var.uid, `route:${route}`, "used", null).catch(() => {});
}

/** The page profiles, for the apps' page reader. Cached by ETag; the apps fetch at launch and daily. */
app.get("/api/client/profiles", async (c) => {
  const tag = profilesTag();
  if (c.req.header("If-None-Match") === tag) return c.body(null, 304);
  c.header("ETag", tag);
  return c.json({ profiles: PROFILES });
});

/**
 * Pages due for a look, Amazon's and the carriers', reserved for this device. `amazon=1` when the
 * device is signed in to Amazon; `carriers=0` for Amazon's alone. Each job names the profile to read it with.
 */
app.get("/api/client/pages/queue", async (c) => {
  const uid = c.var.uid;
  const limit = Math.min(Math.max(Number(c.req.query("limit")) || 6, 1), 10);
  // `carriers=0`: Amazon only (an Amazon run, or a wake for one).
  const carriers = c.req.query("carriers") === "0" ? { pausedUntil: null, items: [] } : await carrierJobs(c, limit);
  const jobs: { id: string; title: string; kind: "carrier" | "amazon"; url: string; profile: string }[] = [];
  for (const i of carriers.items) {
    const p = profileForUrl(i.url!);
    if (p) jobs.push({ id: i.id, title: i.title, kind: "carrier", url: i.url!, profile: p.id });
  }
  if (c.req.query("amazon") === "1" && jobs.length < limit) {
    const due = (await amazonQueue(c.env.DB, uid)).slice(0, limit - jobs.length);
    const mine = await claimWebItems(c.env.DB, uid, due.map((d) => d.id), WEB_CLAIM_MS);
    for (const d of due) {
      const p = profileForUrl(d.url!);
      if (mine.has(d.id) && p) jobs.push({ id: d.id, title: d.title, kind: "amazon", url: d.url!, profile: p.id });
    }
  }
  await markRoute(c, "pages/queue");
  return c.json({ carriers_paused_until: carriers.pausedUntil, jobs });
});

/**
 * One job's page, as the reader found it with its profile: `{ ...read }`, or `{ reads: [...] }`
 * for an Amazon order page and the box's page it led to. Also `tz`, the device's time zone, for
 * Amazon's "Arriving Thursday". The answer's `stop` ends the app's run; `wall` says why.
 */
app.post("/api/shipments/:id/page-read", async (c) => {
  const uid = c.var.uid;
  const s = await getShipment(c.env.DB, uid, c.req.param("id"));
  if (!s) return c.json({ error: "not found" }, 404);
  const body = await c.req.json().catch(() => null);
  const reads = parsePageReads(body);
  if (!reads) return c.json({ error: "expected a page read" }, 400);
  const profile = profileById(reads[0]!.profile);
  if (!profile) return c.json({ error: `unknown profile ${reads[0]!.profile}` }, 400);
  await markRoute(c, "page-read");

  if (profile.parser === "amazon") {
    const tz = typeof (body as { tz?: unknown })?.tz === "string" ? safeZone((body as { tz: string }).tz) : c.env.TIMEZONE ?? "America/New_York";
    const update = amazonUpdate(reads, new Date(), tz);
    const empty = amazonUpdateEmpty(update);
    const r = await applyAmazon(c, s, empty ? { source: "amazon", error: "unreadable" } : update);
    if (r.status !== 200) return c.json(r.json, r.status);
    const wall = typeof update.error === "string" ? update.error : null;
    return c.json({
      ok: !wall && !empty,
      error: wall ?? (empty ? "unreadable" : undefined),
      wall,
      stop: !!wall,
      status_text: (update.status_text as string | undefined) ?? null,
      eta_date: (update.eta_date as string | undefined) ?? null,
      items: (update.items as unknown[] | undefined)?.length ?? 0,
      merged: (r.json as { merged?: string }).merged,
    });
  }

  if (!s.carrier || !s.tracking_number) return c.json({ error: "no carrier number" }, 400);
  const read = reads.at(-1)!;
  if (read.wall === "challenge") {
    await recordWebError(c.env.DB, s, "challenge");
    await setClientState(c.env.DB, uid, "web", "challenge", s.carrier);
    return c.json({ ok: false, error: "challenge", wall: "challenge", stop: true });
  }
  const r = await applyCarrierPage(c, s, toWebPage(read));
  return c.json({ ...r, wall: r.error === "challenge" ? "challenge" : null });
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
    /** What this server can do, for apps that check before using a newer route. */
    features: ["pages"],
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
  await saveDevice(c.env.DB, c.var.uid, b.handle, typeof b.name === "string" ? b.name.slice(0, 100) : null, prefs, c.var.session);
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
