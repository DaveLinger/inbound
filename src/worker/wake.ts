// Waking the iPhone to read carrier pages. Packages only the apps can check (USPS, and UPS or
// FedEx without keys) would otherwise wait for iOS to give the app background time, which can be
// hours. When something is due and no device has read a page lately, the server sends a silent
// push through the relay; the app gets a few seconds to read a page or two.
import type { Env } from "./env.ts";
import { activeUsers, getClientState, setClientState, webQueue, type Uid } from "./db.ts";
import { deviceHandles, relayUrl } from "./notify.ts";

const MIN = 60_000;
/** Apple lets only a few silent pushes a hour through; asking more often just gets them dropped. */
export const WAKE_GAP_MS = 30 * MIN;
/** A device read a page this recently (a Mac that's on, a phone in use): no need to wake anything. */
const RECENT_READ_MS = 30 * MIN;
/** After a robot check the apps leave the carrier's site alone; matches the web queue's pause. */
const CHALLENGE_PAUSE_MS = 6 * 60 * MIN;

/** Whether to wake the apps now. Pure, for the tests. */
export function shouldWake(o: { due: number; devices: number; lastWake: string | null; lastRead: { value: string; updated_at: string } | null }, now = Date.now()): boolean {
  if (!o.due || !o.devices) return false;
  if (o.lastWake && now - Date.parse(o.lastWake) < WAKE_GAP_MS) return false;
  if (o.lastRead) {
    const age = now - Date.parse(o.lastRead.updated_at);
    if (o.lastRead.value === "challenge" && age < CHALLENGE_PAUSE_MS) return false;
    if (age < RECENT_READ_MS) return false;
  }
  return true;
}

/** Wakes each person's devices when their own carrier-page reads are due. */
export async function wakeApps(env: Env): Promise<number> {
  let sent = 0;
  for (const uid of await activeUsers(env.DB)) sent += await wakeFor(env, uid);
  return sent;
}

async function wakeFor(env: Env, uid: Uid): Promise<number> {
  const db = env.DB;
  const [due, handles, wake, read] = await Promise.all([
    webQueue(db, uid, Date.now(), env.TIMEZONE),
    deviceHandles(db, uid),
    getClientState(db, uid, "wake"),
    getClientState(db, uid, "web"),
  ]);
  if (!shouldWake({ due: due.length, devices: handles.length, lastWake: wake?.updated_at ?? null, lastRead: read })) return 0;
  await setClientState(db, uid, "wake", "sent", String(due.length));
  let sent = 0;
  for (const handle of handles) {
    try {
      const res = await fetch(`${relayUrl(env)}/v1/send`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ handle, background: true, data: { wake: "web" } }),
      });
      if (res.ok) sent++;
      // A 410 is handled by the next real notification, which forgets the device.
    } catch (err) {
      console.error("wake failed", err);
    }
  }
  return sent;
}
