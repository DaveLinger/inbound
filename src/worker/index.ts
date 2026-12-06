import { app } from "./api.ts";
import { handleEmail } from "./email.ts";
import type { Env } from "./env.ts";
import { autoArchiveDelivered } from "./db.ts";
import { pollDue } from "./poll.ts";
import { notifyChanges } from "./notify.ts";
import { wakeApps } from "./wake.ts";
import { prepare, withSettings } from "./settings.ts";
import { purgeRemoved } from "./people.ts";

// Every entry point sees keys entered in the apps as if they were Worker secrets: each person's
// own, once it knows whose request or package it is.
export default {
  async fetch(req: Request, rawEnv: Env, ctx: ExecutionContext) {
    return app.fetch(req, await prepare(rawEnv), ctx);
  },

  async scheduled(_controller: ScheduledController, rawEnv: Env, ctx: ExecutionContext) {
    const env = await prepare(rawEnv);
    ctx.waitUntil(
      pollDue(env.DB, (uid) => withSettings(env, uid))
        .then((results) => {
          if (results.length) console.log("poll", JSON.stringify(results));
        })
        // Then tell the apps what changed (and send anything quiet hours held back).
        .then(() => notifyChanges(env))
        .then((n) => {
          if (n.events || n.sent) console.log("notify", JSON.stringify(n));
        })
        // Packages only the apps can check: wake the iPhone if nothing has read them lately.
        .then(() => wakeApps(env))
        .then((n) => {
          if (n) console.log("woke", n);
        })
        .catch((e) => console.error("poll/notify", e)),
    );
    // People removed more than 30 days ago: their data goes.
    ctx.waitUntil(
      purgeRemoved(env.DB).then((n) => {
        if (n) console.log("deleted removed people", n);
      }),
    );
    // Delivered packages clear off the main list on their own a day later.
    const days = Number(env.AUTO_ARCHIVE_DAYS ?? 1);
    if (days > 0) {
      ctx.waitUntil(
        autoArchiveDelivered(env.DB, days).then((n) => {
          if (n) console.log("auto-archived", n);
        }),
      );
    }
  },

  async email(message: ForwardableEmailMessage, rawEnv: Env, _ctx: ExecutionContext) {
    await handleEmail(message, await prepare(rawEnv));
  },
} satisfies ExportedHandler<Env>;
