// Push notifications: notices what changed since last time, then sends each device what it
// asked for through the Inbound relay (which holds the APNs key).
import type { Env } from "./env.ts";
import {
  composeWithEvents,
  detect,
  detectAmazon,
  detectService,
  inQuietHours,
  parsePrefs,
  wants,
  type DevicePrefs,
  type Message,
  type NotifyEvent,
  type Seen,
  type ShipmentLike,
} from "./notify-core.ts";
import { activeUsers, asUid, type Uid } from "./db.ts";

export const DEFAULT_RELAY = "https://push.linger.dev";
export const relayUrl = (env: Env) => (env.RELAY_URL || DEFAULT_RELAY).replace(/\/+$/, "");

const now = () => new Date().toISOString();

interface DeviceRow {
  handle: string;
  user_id: number;
  name: string | null;
  prefs: string;
}

/**
 * Compares every active package (and the Amazon session) with what was last notified, records
 * the new state, and sends. Safe to run from several places at once: each change is claimed
 * with a conditional update, so only one run sends it. Covers everyone on the server; each
 * person's news goes only to their own devices.
 */
export async function notifyChanges(env: Env): Promise<{ events: number; sent: number }> {
  const db = env.DB;
  await noteStaleApps(db);
  const [{ results: ships }, { results: seen }, { results: clients }] = await Promise.all([
    db.prepare(
      `SELECT user_id, id, title, status, eta_date, eta_window, status_text, direction, merchant, created_via, archived_at
       FROM shipments WHERE /* all users */ archived_at IS NULL AND user_id IN (SELECT id FROM users WHERE disabled_at IS NULL)`,
    ).all<ShipmentLike & { user_id: number }>(),
    db.prepare("SELECT /* all users */ user_id, key, status, eta_date FROM notify_state").all<Seen & { user_id: number; key: string }>(),
    db.prepare("SELECT /* all users */ user_id, key, value, detail FROM client_state WHERE key NOT LIKE 'route:%'").all<{ user_id: number; key: string; value: string; detail: string | null }>(),
  ]);
  const prev = new Map(seen.map((r) => [`${r.user_id}|${r.key}`, r]));
  const events: { uid: number; e: NotifyEvent }[] = [];

  for (const s of ships) {
    const uid = asUid(s.user_id);
    const p = prev.get(`${uid}|${s.id}`);
    if (p && p.status === s.status && p.eta_date === s.eta_date) continue;
    if (!(await claim(db, uid, s.id, p, s.status, s.eta_date))) continue;
    const e = detect(s, p);
    if (e) events.push({ uid, e });
  }
  for (const c of clients) {
    const uid = asUid(c.user_id);
    const key = `client:${c.key}`;
    const p = prev.get(`${uid}|${key}`);
    if (p?.status === c.value) continue;
    if (!(await claim(db, uid, key, p, c.value, null))) continue;
    const e = c.key === "amazon" ? detectAmazon(c.value, p?.status) : detectService(c.key, c.value, c.detail, p?.status);
    if (e) events.push({ uid, e });
  }

  const pendingCount = (await db.prepare("SELECT COUNT(*) AS n FROM pending_notifications").first<{ n: number }>())?.n ?? 0;
  if (!events.length && !pendingCount) return { events: 0, sent: 0 };
  const { results: devices } = await db
    .prepare("SELECT /* all users */ user_id, handle, name, prefs FROM devices WHERE user_id IN (SELECT id FROM users WHERE disabled_at IS NULL)")
    .all<DeviceRow>();
  let sent = 0;
  for (const d of devices) {
    const prefs = parsePrefs(JSON.parse(d.prefs));
    if (!prefs) continue;
    const mine = events.filter((x) => x.uid === d.user_id).map((x) => x.e);
    sent += await deliver(env, d.handle, prefs, mine.filter((e) => wants(prefs, e)));
  }
  return { events: events.length, sent };
}

/**
 * Packages only the apps can check that no device has read in 12 hours: recorded as client_state
 * "apps" (stale, with the count, or ok) so the change is notified once, like Amazon sign-in.
 */
async function noteStaleApps(db: D1Database) {
  for (const uid of await activeUsers(db)) {
    const row = await db
      .prepare(
        `SELECT COUNT(*) AS n FROM shipments
          WHERE user_id = ? AND archived_at IS NULL AND aggregator = 'web' AND status != 'delivered' AND tracking_number IS NOT NULL
            AND julianday('now') - julianday(created_at) < 45
            AND julianday('now') - julianday(COALESCE(client_checked_at, created_at)) > 0.5`,
      )
      .bind(uid)
      .first<{ n: number }>();
    const n = row?.n ?? 0;
    const value = n > 0 ? "stale" : "ok";
    const prev = await db.prepare("SELECT value, detail FROM client_state WHERE user_id = ? AND key = 'apps'").bind(uid).first<{ value: string; detail: string | null }>();
    if (prev ? prev.value === value && prev.detail === String(n) : value === "ok") continue;
    await db
      .prepare(
        `INSERT INTO client_state (user_id, key, value, detail, updated_at) VALUES (?, 'apps', ?, ?, ?)
         ON CONFLICT (user_id, key) DO UPDATE SET value = excluded.value, detail = excluded.detail, updated_at = excluded.updated_at`,
      )
      .bind(uid, value, String(n), now())
      .run();
  }
}

/** Records the new state; false if another run got there first. */
async function claim(db: D1Database, uid: Uid, key: string, p: Seen | undefined, status: string, eta: string | null): Promise<boolean> {
  const res = p
    ? await db
        .prepare("UPDATE notify_state SET status = ?, eta_date = ? WHERE user_id = ? AND key = ? AND status IS ? AND eta_date IS ?")
        .bind(status, eta, uid, key, p.status, p.eta_date)
        .run()
    : await db.prepare("INSERT OR IGNORE INTO notify_state (user_id, key, status, eta_date) VALUES (?,?,?,?)").bind(uid, key, status, eta).run();
  return (res.meta.changes ?? 0) > 0;
}

/** A change you made yourself (marked delivered, added by hand): note it without notifying. */
export async function markSeen(db: D1Database, uid: Uid, id: string) {
  await db
    .prepare(
      `INSERT INTO notify_state (user_id, key, status, eta_date) SELECT user_id, id, status, eta_date FROM shipments WHERE id = ? AND user_id = ?
       ON CONFLICT (user_id, key) DO UPDATE SET status = excluded.status, eta_date = excluded.eta_date`,
    )
    .bind(id, uid)
    .run();
}

/** How long a notification that can't be sent keeps being tried, once a cron run. After that it's old news. */
const RETRY_MS = 24 * 3600_000;

async function deliver(env: Env, handle: string, prefs: DevicePrefs, fresh: NotifyEvent[]): Promise<number> {
  const db = env.DB;
  const ts = now();
  if (inQuietHours(prefs)) {
    // Everything waits for quiet hours to end, problems included.
    await hold(db, handle, fresh.map((event) => ({ event, since: ts })));
    return 0;
  }
  const { results: waiting } = await db
    .prepare("DELETE FROM pending_notifications WHERE handle = ? RETURNING id, event, created_at")
    .bind(handle)
    .all<{ id: number; event: string; created_at: string }>();
  waiting.sort((a, b) => a.id - b.id);
  const since = new Map<NotifyEvent, string>(waiting.map((w) => [JSON.parse(w.event) as NotifyEvent, w.created_at]));
  for (const e of fresh) since.set(e, ts);

  const queue = composeWithEvents([...since.keys()], prefs);
  let sent = 0;
  while (queue.length) {
    const { result, retry } = await trySend(env, handle, queue[0]!.message);
    if (result === "gone") return sent;
    if (retry) {
      // The relay or Apple is down: this one and the rest wait for the next run.
      const left = queue.flatMap((q) => q.events).map((event) => ({ event, since: since.get(event)! }));
      await hold(db, handle, left.filter((x) => Date.now() - Date.parse(x.since) < RETRY_MS));
      return sent;
    }
    if (result === "ok") sent++;
    queue.shift();
  }
  return sent;
}

/** Keeps events for later: until quiet hours end, or the relay answers again. */
async function hold(db: D1Database, handle: string, list: { event: NotifyEvent; since: string }[]) {
  if (!list.length) return;
  await db.batch(
    list.map((x) => db.prepare("INSERT INTO pending_notifications (handle, event, created_at) VALUES (?,?,?)").bind(handle, JSON.stringify(x.event), x.since)),
  );
}

/** Sends one notification. A device the relay says is gone is forgotten. */
export async function sendOne(env: Env, handle: string, m: Message): Promise<"ok" | "gone" | string> {
  return (await trySend(env, handle, m)).result;
}

/** `retry`: it failed in a way that passes (no answer, too many at once, a server error). */
async function trySend(env: Env, handle: string, m: Message): Promise<{ result: "ok" | "gone" | string; retry?: boolean }> {
  let error: string;
  let retry = true;
  try {
    const res = await fetch(`${relayUrl(env)}/v1/send`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ handle, ...m }),
    });
    if (res.ok) {
      await env.DB.prepare("UPDATE devices SET last_error = NULL WHERE /* all users: by device */ handle = ? AND last_error IS NOT NULL").bind(handle).run()
        .catch((e) => console.error("clearing push error", e)); // It was sent: a failure here mustn't send it again.
      return { result: "ok" };
    }
    if (res.status === 410) {
      await env.DB.prepare("DELETE FROM devices WHERE /* all users: by device */ handle = ?").bind(handle).run();
      return { result: "gone" };
    }
    retry = res.status === 429 || res.status >= 500;
    error = (await res.json<{ error?: string }>().catch(() => ({}) as { error?: string })).error ?? `relay: HTTP ${res.status}`;
  } catch (err) {
    error = `relay: ${err instanceof Error ? err.message : String(err)}`;
  }
  console.error("push failed", error);
  await env.DB.prepare("UPDATE devices SET last_error = ? WHERE /* all users: by device */ handle = ?").bind(error.slice(0, 300), handle).run();
  return { result: error, retry };
}

/**
 * A device turning notifications on. The handle comes from the relay and only that device knows
 * it, so a device signed in as someone new (a shared iPad) moves to them. With `session` (the hash
 * of the session token it signed in with), signing out forgets the device.
 */
export async function saveDevice(db: D1Database, uid: Uid, handle: string, name: string | null, prefs: DevicePrefs, session?: string) {
  const ts = now();
  await db.batch([
    // Notifications held for quiet hours belong to whoever the device was signed in as.
    db.prepare("DELETE FROM pending_notifications WHERE handle IN (SELECT handle FROM devices WHERE handle = ? AND user_id != ?)").bind(handle, uid),
    db
      .prepare(
        `INSERT INTO devices (user_id, handle, name, prefs, session_hash, created_at, updated_at) VALUES (?,?,?,?,?,?,?)
         ON CONFLICT (handle) DO UPDATE SET user_id = excluded.user_id, name = excluded.name, prefs = excluded.prefs,
           session_hash = excluded.session_hash, updated_at = excluded.updated_at`,
      )
      .bind(uid, handle, name, JSON.stringify(prefs), session ?? null, ts, ts),
  ]);
}

export async function removeDevice(db: D1Database, uid: Uid, handle: string) {
  await db.prepare("DELETE FROM devices WHERE user_id = ? AND handle = ?").bind(uid, handle).run();
}

/** Whether this device is signed in as this person. */
export async function ownsDevice(db: D1Database, uid: Uid, handle: string): Promise<boolean> {
  return !!(await db.prepare("SELECT 1 FROM devices WHERE user_id = ? AND handle = ?").bind(uid, handle).first());
}

/** This person's devices. */
export async function deviceHandles(db: D1Database, uid: Uid): Promise<string[]> {
  const { results } = await db.prepare("SELECT handle FROM devices WHERE user_id = ?").bind(uid).all<{ handle: string }>();
  return results.map((r) => r.handle);
}

/** Devices with notifications on. Apps also register with none chosen, just to be woken for page reads. */
export async function deviceCount(db: D1Database, uid: Uid): Promise<number> {
  return (
    (await db.prepare("SELECT COUNT(*) AS n FROM devices WHERE user_id = ? AND json_array_length(json_extract(prefs, '$.events')) > 0").bind(uid).first<{ n: number }>())?.n ?? 0
  );
}

export { parsePrefs };
