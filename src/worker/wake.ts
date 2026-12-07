// Waking the iPhone to do what only the apps can: read carrier pages (USPS, and UPS or FedEx
// without keys) and Amazon order pages. Otherwise those wait for iOS to give the app background
// time, which can be hours. When something is due, the server sends a silent push through the
// relay; the app gets about 30 seconds to read a page or two.
import type { Env } from "./env.ts";
import { activeUsers, amazonQueue, getClientState, setClientState, webQueue, type Uid } from "./db.ts";
import { deviceHandles, relayUrl } from "./notify.ts";

const MIN = 60_000;
/** Apple lets only a few silent pushes a hour through; asking more often just gets them dropped. */
export const WAKE_GAP_MS = 30 * MIN;
/** A device read a page this recently (a Mac that's on, a phone in use): no need to wake anything. */
const RECENT_READ_MS = 30 * MIN;
/** After a robot check the apps leave the carrier's site alone; matches the web queue's pause. */
const CHALLENGE_PAUSE_MS = 6 * 60 * MIN;
/** How often an Amazon order is worth a look; matches the apps' own 30-minute gap. */
export const AMAZON_GAP_MS = 30 * MIN;

type State = { value: string; updated_at: string } | null;

/**
 * What to wake the apps for now, or null. Pure, for the tests.
 * web: carrier pages are due and no device has read one lately.
 * amazon: someone signed in to Amazon in the app has an order nobody has checked for 30 minutes.
 * A signed-out session or a robot check needs the person, so it never wakes anything.
 */
export function wakePlan(
  o: { due: number; lastRead: State; amazon: { client_checked_at: string | null }[]; amazonState: State; devices: number; lastWake: string | null },
  now = Date.now(),
): { web: boolean; amazon: boolean } | null {
  if (!o.devices) return null;
  if (o.lastWake && now - Date.parse(o.lastWake) < WAKE_GAP_MS) return null;
  let web = o.due > 0;
  if (web && o.lastRead) {
    const age = now - Date.parse(o.lastRead.updated_at);
    if (age < RECENT_READ_MS || (o.lastRead.value === "challenge" && age < CHALLENGE_PAUSE_MS)) web = false;
  }
  const amazon = o.amazonState?.value === "signed_in"
    && o.amazon.some((i) => !i.client_checked_at || now - Date.parse(i.client_checked_at) >= AMAZON_GAP_MS);
  return web || amazon ? { web, amazon } : null;
}

/** Wakes each person's devices when their own carrier-page reads are due. */
export async function wakeApps(env: Env): Promise<number> {
  let sent = 0;
  for (const uid of await activeUsers(env.DB)) sent += await wakeFor(env, uid);
  return sent;
}

async function wakeFor(env: Env, uid: Uid): Promise<number> {
  const db = env.DB;
  const [due, handles, wake, read, amazon, amazonState] = await Promise.all([
    webQueue(db, uid, Date.now(), env.TIMEZONE),
    deviceHandles(db, uid),
    getClientState(db, uid, "wake"),
    getClientState(db, uid, "web"),
    amazonQueue(db, uid),
    getClientState(db, uid, "amazon"),
  ]);
  const plan = wakePlan({ due: due.length, lastRead: read, amazon, amazonState, devices: handles.length, lastWake: wake?.updated_at ?? null });
  if (!plan) return 0;
  await setClientState(db, uid, "wake", "sent", [plan.web && "web", plan.amazon && "amazon"].filter(Boolean).join(","));
  // Apps before 0.6 know only wake: "web"; the amazon flag is new and older apps ignore it.
  const data = { wake: plan.web ? "web" : "amazon", ...(plan.amazon ? { amazon: 1 } : {}) };
  let sent = 0;
  for (const handle of handles) {
    try {
      const res = await fetch(`${relayUrl(env)}/v1/send`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ handle, background: true, data }),
      });
      if (res.ok) sent++;
      // A 410 is handled by the next real notification, which forgets the device.
    } catch (err) {
      console.error("wake failed", err);
    }
  }
  return sent;
}
