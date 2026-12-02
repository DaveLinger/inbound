// `npm run deploy`: Dave's account gets wrangler.linger.jsonc (inbound.linger.dev); any other
// account gets the generic wrangler.jsonc. Keeps a stray deploy from replacing the live server
// with an empty one.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const linger = readFileSync(new URL("../wrangler.linger.jsonc", import.meta.url), "utf8").match(/"account_id":\s*"(\w+)"/)?.[1];
let who = "";
try {
  who = execFileSync("npx", ["wrangler", "whoami"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
} catch {}
const args = ["wrangler", "deploy", ...(linger && who.includes(linger) ? ["-c", "wrangler.linger.jsonc"] : []), ...process.argv.slice(2)];
console.log("> npx", args.join(" "));
process.exit(spawnSync("npx", args, { stdio: "inherit" }).status ?? 1);
