// Every query on a per-person table says whose rows it means: `user_id` in the SQL, or a
// `/* all users */` comment for the few that are meant to cover everyone (the poller, the
// notifier, auto-archive). One forgotten filter would show one person's packages to another.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const PER_PERSON = ["shipments", "emails", "devices", "ai_usage", "settings", "client_state", "notify_state", "sessions", "invites"];
const TOUCHES = new RegExp(String.raw`\b(from|update|into|join)\s+(?:or\s+\w+\s+)?(${PER_PERSON.join("|")})\b`, "i");

/** String and template literals in a source file; a template keeps its `${…}` parts, nested ones included. */
function literals(src: string): string[] {
  const out: string[] = [];
  // Reads a template starting at the backtick at i; returns the index just past its end.
  const template = (i: number): number => {
    let j = i + 1;
    while (j < src.length && src[j] !== "`") {
      if (src[j] === "\\") j += 2;
      else if (src[j] === "$" && src[j + 1] === "{") {
        let depth = 1;
        j += 2;
        while (j < src.length && depth) {
          if (src[j] === "`") j = template(j);
          else {
            if (src[j] === "{") depth++;
            else if (src[j] === "}") depth--;
            j++;
          }
        }
      } else j++;
    }
    return j + 1;
  };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === "/" && src[i + 1] === "/") i = src.indexOf("\n", i);
    else if (ch === "`") {
      const end = template(i);
      out.push(src.slice(i, end));
      i = end - 1;
    } else if (ch === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== '"' && src[j] !== "\n") j += src[j] === "\\" ? 2 : 1;
      out.push(src.slice(i, j + 1));
      i = j;
    }
    if (i < 0) break;
  }
  return out;
}

const DIR = join(import.meta.dirname, "../src/worker");
// ui.ts is the web page (no SQL); the rest talk to D1.
const files = readdirSync(DIR).filter((f) => f.endsWith(".ts") && f !== "ui.ts");

test("every query on a per-person table filters by person", () => {
  const missing: string[] = [];
  for (const f of files) {
    for (const lit of literals(readFileSync(join(DIR, f), "utf8"))) {
      if (!TOUCHES.test(lit) || !/\b(select|update|insert|delete)\b/i.test(lit)) continue;
      if (/\buser_id\b/.test(lit) || lit.includes("/* all users")) continue;
      missing.push(`${f}: ${lit.replace(/\s+/g, " ").slice(0, 140)}`);
    }
  }
  assert.deepEqual(missing, [], "queries with no user_id (add one, or /* all users */ if it's meant to cover everyone)");
});

test("the check notices a query without a filter", () => {
  const sample = '"SELECT * FROM shipments WHERE id = ?"';
  assert.ok(TOUCHES.test(sample) && !/\buser_id\b/.test(sample));
});
