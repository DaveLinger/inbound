import { app } from "./api.ts";
import { handleEmail } from "./email.ts";
import type { Env } from "./env.ts";
import { autoArchiveDelivered } from "./db.ts";
import { pollDue } from "./poll.ts";

export default {
  fetch: app.fetch,

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(
      pollDue(env.DB, env).then((results) => {
        if (results.length) console.log("poll", JSON.stringify(results));
      }),
    );
    // Delivered packages clear off the main list on their own after a few days.
    const days = Number(env.AUTO_ARCHIVE_DAYS ?? 3);
    if (days > 0) {
      ctx.waitUntil(
        autoArchiveDelivered(env.DB, days).then((n) => {
          if (n) console.log("auto-archived", n);
        }),
      );
    }
  },

  async email(message: ForwardableEmailMessage, env: Env, _ctx: ExecutionContext) {
    await handleEmail(message, env);
  },
} satisfies ExportedHandler<Env>;
