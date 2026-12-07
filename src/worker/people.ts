// People on a shared server (docs/multi-user.md): adding someone, their forwarding address,
// signing in (a generated password, or a session token from Sign in with Apple), invites,
// and removing someone (disabled for 30 days, then deleted).
import { asUid, OWNER, type Uid } from "./db.ts";

const now = () => new Date().toISOString();
const DAY = 86_400_000;
/** How long someone removed stays restorable before their data is deleted. */
export const REMOVE_AFTER_DAYS = 30;
/** How long an invite code works. */
export const INVITE_DAYS = 7;

export interface Person {
  id: Uid;
  name: string;
  is_owner: number;
  apple_sub: string | null;
  ingest_address: string | null;
  password_hash: string | null;
  created_at: string;
  disabled_at: string | null;
  last_seen_at: string | null;
}

const enc = new TextEncoder();
const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export async function sha256(s: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s))));
}

/** Random text from an alphabet with no look-alikes (no 0/o, 1/l/i). */
export function randomText(n: number, alphabet = "abcdefghjkmnpqrstuvwxyz23456789"): string {
  const bytes = crypto.getRandomValues(new Uint8Array(n));
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

/** A person's own part of a forwarding address: their first name, or an email's prefix, kept to letters and digits. */
export function addressSlug(name: string): string {
  const first = name.trim().split(/[\s@._+-]+/)[0] ?? "";
  const slug = first
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 20);
  return slug || "pkg";
}

// MARK: People

export async function getPerson(db: D1Database, uid: Uid): Promise<Person | null> {
  return db.prepare("SELECT * FROM users WHERE id = ?").bind(uid).first<Person>();
}

export async function listPeople(db: D1Database): Promise<(Person & { month_usd: number; packages: number })[]> {
  const month = new Date().toISOString().slice(0, 7) + "-01";
  const { results } = await db
    .prepare(
      `SELECT u.*,
              (SELECT COALESCE(SUM(cost_usd), 0) FROM ai_usage a WHERE /* all users: per row */ a.user_id = u.id AND a.at >= ?) AS month_usd,
              (SELECT COUNT(*) FROM shipments s WHERE /* all users: per row */ s.user_id = u.id AND s.archived_at IS NULL) AS packages
         FROM users u ORDER BY u.is_owner DESC, u.id`,
    )
    .bind(month)
    .all<Person & { month_usd: number; packages: number }>();
  return results;
}

/**
 * Adds someone. Their forwarding address is `<name>-<random>@<domain>`, on the owner's email
 * domain; null when the owner hasn't set one up yet (it's filled in later by setDomain).
 */
export async function addPerson(db: D1Database, name: string, domain: string | null): Promise<Person> {
  const clean = name.trim().slice(0, 60);
  if (!clean) throw new PeopleError("Enter a name.");
  for (let attempt = 0; attempt < 5; attempt++) {
    const address = domain ? `${addressSlug(clean)}-${randomText(6)}@${domain}` : null;
    try {
      const row = await db
        .prepare("INSERT INTO users (name, is_owner, ingest_address, created_at) VALUES (?, 0, ?, ?) RETURNING *")
        .bind(clean, address, now())
        .first<Person>();
      return row!;
    } catch (e) {
      // The random part collided with someone else's address: try another.
      if (!/unique/i.test(String(e))) throw e;
    }
  }
  throw new PeopleError("Couldn't make a unique forwarding address. Try again.");
}

/** Gives everyone without a forwarding address one on this domain (the owner set up email after adding people). */
export async function fillAddresses(db: D1Database, domain: string): Promise<void> {
  const { results } = await db.prepare("SELECT id, name FROM users WHERE is_owner = 0 AND ingest_address IS NULL").all<{ id: number; name: string }>();
  for (const p of results) {
    await db.prepare("UPDATE users SET ingest_address = ? WHERE id = ? AND ingest_address IS NULL").bind(`${addressSlug(p.name)}-${randomText(6)}@${domain}`, p.id).run();
  }
}

export async function renamePerson(db: D1Database, uid: Uid, name: string): Promise<void> {
  const clean = name.trim().slice(0, 60);
  if (!clean) throw new PeopleError("Enter a name.");
  await db.prepare("UPDATE users SET name = ? WHERE id = ?").bind(clean, uid).run();
}

/** A new password for someone (the App Review account, say), shown once. Null takes it away. */
export async function setPassword(db: D1Database, uid: Uid, on: boolean): Promise<string | null> {
  if (uid === OWNER) throw new PeopleError("The owner signs in with the server password.");
  const password = on ? randomText(20) : null;
  await db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").bind(password ? await sha256(password) : null, uid).run();
  return password;
}

/**
 * Removes someone: they're signed out everywhere, their address stops taking mail and their
 * packages stop being looked up. Restorable for REMOVE_AFTER_DAYS.
 */
export async function disablePerson(db: D1Database, uid: Uid): Promise<void> {
  if (uid === OWNER) throw new PeopleError("The owner can't be removed.");
  await db.batch([
    db.prepare("UPDATE users SET disabled_at = ? WHERE id = ? AND disabled_at IS NULL").bind(now(), uid),
    db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(uid),
    db.prepare("DELETE FROM invites WHERE user_id = ?").bind(uid),
  ]);
}

export async function restorePerson(db: D1Database, uid: Uid): Promise<void> {
  await db.batch([
    db.prepare("UPDATE users SET disabled_at = NULL WHERE id = ?").bind(uid),
    // Packages still on the move get looked up again on the next run.
    db
      .prepare("UPDATE shipments SET next_poll_at = ? WHERE user_id = ? AND archived_at IS NULL AND status != 'delivered' AND carrier IS NOT NULL AND tracking_number IS NOT NULL AND COALESCE(aggregator, '') != 'web'")
      .bind(now(), uid),
  ]);
}

/** Deletes everything of people removed more than REMOVE_AFTER_DAYS ago. Returns how many. */
export async function purgeRemoved(db: D1Database, nowMs = Date.now()): Promise<number> {
  const cutoff = new Date(nowMs - REMOVE_AFTER_DAYS * DAY).toISOString();
  const { results } = await db.prepare("SELECT id FROM users WHERE is_owner = 0 AND disabled_at IS NOT NULL AND disabled_at < ?").bind(cutoff).all<{ id: number }>();
  for (const { id } of results) {
    await db.batch([
      db.prepare("DELETE FROM events WHERE shipment_id IN (SELECT id FROM shipments WHERE user_id = ?)").bind(id),
      db.prepare("DELETE FROM pending_notifications WHERE handle IN (SELECT handle FROM devices WHERE user_id = ?)").bind(id),
      ...["shipments", "emails", "devices", "ai_usage", "settings", "client_state", "notify_state", "sessions", "invites"].map((t) =>
        db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).bind(id),
      ),
      db.prepare("DELETE FROM users WHERE id = ? AND is_owner = 0").bind(id),
    ]);
  }
  return results.length;
}

// MARK: Signing in

/** Whose generated password this is (any username, like the server password). */
export async function personByPassword(db: D1Database, password: string): Promise<Uid | null> {
  if (password.length < 16) return null;
  const row = await db.prepare("SELECT id FROM users WHERE password_hash = ? AND disabled_at IS NULL").bind(await sha256(password)).first<{ id: number }>();
  return row ? asUid(row.id) : null;
}

/** Starts a session for a device; the token is returned once and only its hash is kept. */
export async function startSession(db: D1Database, uid: Uid, label: string | null): Promise<string> {
  const token = "inb_" + randomText(40, "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789");
  await db
    .prepare("INSERT INTO sessions (token_hash, user_id, label, created_at, last_used_at) VALUES (?, ?, ?, ?, ?)")
    .bind(await sha256(token), uid, label?.slice(0, 100) ?? null, now(), now())
    .run();
  return token;
}

/** Whose session token this is. Notes when it was last used (at most hourly, to save writes). */
export async function personBySession(db: D1Database, token: string): Promise<{ uid: Uid; hash: string } | null> {
  if (!token.startsWith("inb_")) return null;
  const hash = await sha256(token);
  const row = await db
    .prepare("SELECT s.user_id, s.last_used_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND u.disabled_at IS NULL")
    .bind(hash)
    .first<{ user_id: number; last_used_at: string | null }>();
  if (!row) return null;
  if (!row.last_used_at || Date.now() - Date.parse(row.last_used_at) > 3600_000) {
    await db.prepare("UPDATE sessions SET last_used_at = ? WHERE /* all users: by token */ token_hash = ?").bind(now(), hash).run();
  }
  return { uid: asUid(row.user_id), hash };
}

export async function listSessions(db: D1Database, uid: Uid) {
  const { results } = await db
    .prepare("SELECT token_hash, label, created_at, last_used_at FROM sessions WHERE user_id = ? ORDER BY COALESCE(last_used_at, created_at) DESC")
    .bind(uid)
    .all<{ token_hash: string; label: string | null; created_at: string; last_used_at: string | null }>();
  // The hash's first part names a session without being enough to use it.
  return results.map((r) => ({ id: r.token_hash.slice(0, 12), label: r.label, created_at: r.created_at, last_used_at: r.last_used_at }));
}

/** Signs out one session, by the id listSessions gives. */
export async function endSession(db: D1Database, uid: Uid, id: string): Promise<boolean> {
  if (!/^[\w-]{12}$/.test(id)) return false;
  const r = await db.prepare("DELETE FROM sessions WHERE user_id = ? AND substr(token_hash, 1, 12) = ?").bind(uid, id).run();
  return (r.meta.changes ?? 0) > 0;
}

export async function endSessionByHash(db: D1Database, uid: Uid, hash: string): Promise<void> {
  await db.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash = ?").bind(uid, hash).run();
}

/** Notes that someone used the server (at most hourly). */
export async function touchPerson(db: D1Database, uid: Uid): Promise<void> {
  const cutoff = new Date(Date.now() - 3600_000).toISOString();
  await db.prepare("UPDATE users SET last_seen_at = ? WHERE id = ? AND (last_seen_at IS NULL OR last_seen_at < ?)").bind(now(), uid, cutoff).run();
}

// MARK: Invites

/** A new one-time invite code for someone; any earlier one stops working. */
export async function createInvite(db: D1Database, uid: Uid): Promise<{ code: string; expires_at: string }> {
  if (uid === OWNER) throw new PeopleError("The owner signs in with the server password.");
  const code = randomText(10);
  const expires = new Date(Date.now() + INVITE_DAYS * DAY).toISOString();
  await db.batch([
    db.prepare("DELETE FROM invites WHERE user_id = ?").bind(uid),
    db.prepare("INSERT INTO invites (code_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)").bind(await sha256(code.toLowerCase()), uid, now(), expires),
  ]);
  return { code, expires_at: expires };
}

/** Uses up an invite code: whose it was, or null if it's wrong, used or expired. */
export async function redeemInvite(db: D1Database, code: string): Promise<Uid | null> {
  const row = await db
    .prepare(
      `UPDATE invites SET used_at = ? WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?
         AND user_id IN (SELECT id FROM users WHERE disabled_at IS NULL)
       RETURNING user_id`,
    )
    .bind(now(), await sha256(code.trim().toLowerCase()), now())
    .first<{ user_id: number }>();
  return row ? asUid(row.user_id) : null;
}

/** Who an invite is for, without using it up (for the join screen). */
export async function inviteInfo(db: D1Database, code: string): Promise<Person | null> {
  return db
    .prepare(
      `SELECT u.* FROM invites i JOIN users u ON u.id = i.user_id
        WHERE /* all users: by code */ i.code_hash = ? AND i.used_at IS NULL AND i.expires_at > ? AND u.disabled_at IS NULL`,
    )
    .bind(await sha256(code.trim().toLowerCase()), now())
    .first<Person>();
}

// MARK: Sign in with Apple

/** Whose Apple ID this is: the person, or null. A removed person comes back with disabled_at set. */
export async function personByAppleSub(db: D1Database, sub: string): Promise<Person | null> {
  return db.prepare("SELECT * FROM users WHERE apple_sub = ?").bind(sub).first<Person>();
}

/**
 * Ties an Apple ID to someone (their first sign-in, or a move to a new Apple ID). An Apple ID
 * still tied to someone else who's active is refused; one left on a removed person moves over.
 */
export async function linkApple(db: D1Database, uid: Uid, sub: string): Promise<void> {
  const holder = await personByAppleSub(db, sub);
  if (holder && holder.id !== uid) {
    if (!holder.disabled_at) throw new PeopleError("This Apple ID already signs in as someone else on this server.");
    await db.prepare("UPDATE users SET apple_sub = NULL WHERE id = ?").bind(holder.id).run();
  }
  await db.prepare("UPDATE users SET apple_sub = ? WHERE id = ?").bind(sub, uid).run();
}

// MARK: Email

/** Whose forwarding address this is, among the people added to the server. The owner's is handled separately. */
export async function personByAddress(db: D1Database, to: string): Promise<Uid | null> {
  const row = await db.prepare("SELECT id FROM users WHERE lower(ingest_address) = lower(?) AND disabled_at IS NULL AND is_owner = 0").bind(to.trim()).first<{ id: number }>();
  return row ? asUid(row.id) : null;
}

export class PeopleError extends Error {}
