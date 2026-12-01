import { app } from "./api.ts";
import { handleEmail } from "./email.ts";
import type { Env } from "./env.ts";
import { pollDue } from "./poll.ts";

export default {
  fetch: app.fetch,

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(
      pollDue(env.DB, env).then((results) => {
        if (results.length) console.log("poll", JSON.stringify(results));
      }),
    );
  },

  async email(message: ForwardableEmailMessage, env: Env, _ctx: ExecutionContext) {
    await handleEmail(message, env);
  },
} satisfies ExportedHandler<Env>;
