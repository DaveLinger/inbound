import m0001 from "../../migrations/0001_init.sql";
import m0002 from "../../migrations/0002_aggregator.sql";
import m0003 from "../../migrations/0003_import_ref.sql";
import m0004 from "../../migrations/0004_client_updates.sql";
import m0005 from "../../migrations/0005_items.sql";
import m0006 from "../../migrations/0006_push.sql";
import m0007 from "../../migrations/0007_settings.sql";
import m0008 from "../../migrations/0008_carrier_name.sql";
import m0009 from "../../migrations/0009_ai_usage.sql";
import m0010 from "../../migrations/0010_email_message_id.sql";
import m0011 from "../../migrations/0011_web_claim.sql";
import m0012 from "../../migrations/0012_users.sql";
import m0013 from "../../migrations/0013_people.sql";
import m0014 from "../../migrations/0014_device_session.sql";

/**
 * The migrations in /migrations, bundled into the Worker (wrangler.jsonc imports .sql files as
 * text). Add new ones here as well. Names are the file names, which is how
 * `wrangler d1 migrations apply` records them, so the two can be mixed.
 */
const MIGRATIONS: [string, string][] = [
  ["0001_init.sql", m0001],
  ["0002_aggregator.sql", m0002],
  ["0003_import_ref.sql", m0003],
  ["0004_client_updates.sql", m0004],
  ["0005_items.sql", m0005],
  ["0006_push.sql", m0006],
  ["0007_settings.sql", m0007],
  ["0008_carrier_name.sql", m0008],
  ["0009_ai_usage.sql", m0009],
  ["0010_email_message_id.sql", m0010],
  ["0011_web_claim.sql", m0011],
  ["0012_users.sql", m0012],
  ["0013_people.sql", m0013],
  ["0014_device_session.sql", m0014],
];

let done: Promise<void> | undefined;

/**
 * Brings the database up to date: a fresh deploy creates its tables on the first request, and
 * a deploy with new migrations applies them, with no `wrangler d1 migrations apply` step.
 * Runs once per Worker instance; a failure is retried on the next request.
 */
export function ensureSchema(db: D1Database): Promise<void> {
  done ??= migrate(db).catch((e) => {
    done = undefined;
    throw e;
  });
  return done;
}

async function migrate(db: D1Database): Promise<void> {
  // The same table wrangler keeps.
  await db
    .prepare(
      "CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)",
    )
    .run();
  const { results } = await db.prepare("SELECT name FROM d1_migrations").all<{ name: string }>();
  const applied = new Set(results.map((r) => r.name));
  for (const [name, sql] of MIGRATIONS) {
    if (applied.has(name)) continue;
    const stmts = statements(sql).map((s) => db.prepare(s));
    // One batch is one transaction: the migration and its record land together or not at all.
    await db.batch([...stmts, db.prepare("INSERT INTO d1_migrations (name) VALUES (?)").bind(name)]);
    console.log("migrated", name);
  }
}

/** Splits a migration into statements. Ours have no triggers or semicolons inside strings. */
export function statements(sql: string): string[] {
  return sql
    .split("\n")
    .filter((l) => !l.trim().startsWith("--"))
    .join("\n")
    .split(/;\s*(?:\n|$)/)
    .map((s) => s.trim())
    .filter(Boolean);
}
