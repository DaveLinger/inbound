// Phase 0 smoke test: track one or more numbers against the real carrier APIs.
//
//   npm run track -- 1Z999AA10123456784 [more numbers…]
//   npm run track -- --carrier fedex 123456789012
//   npm run track -- --save 1Z…          # also writes raw JSON to fixtures/live/
//   npm run track -- --detect-only 1Z…   # no network, just carrier detection
import { mkdir, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import {
  CarrierError,
  createAdapter,
  detectCarriers,
  normalizeTrackingNumber,
  type CarrierId,
  type TrackingResult,
} from "../carriers/index.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    carrier: { type: "string", short: "c" },
    save: { type: "boolean", default: false },
    json: { type: "boolean", default: false },
    "detect-only": { type: "boolean", default: false },
  },
});

if (positionals.length === 0) {
  console.error("usage: npm run track -- [--carrier ups|fedex|usps] [--save] [--json] <tracking#>…");
  process.exit(2);
}

const CARRIERS: CarrierId[] = ["ups", "fedex", "usps"];
if (values.carrier && !CARRIERS.includes(values.carrier as CarrierId)) {
  console.error(`unknown carrier "${values.carrier}"`);
  process.exit(2);
}

function print(r: TrackingResult) {
  if (values.json) {
    const { raw: _raw, ...rest } = r;
    console.log(JSON.stringify(rest, null, 2));
    return;
  }
  const eta = r.etaDate ? `${r.etaDate}${r.etaWindow ? ` (${r.etaWindow})` : ""}` : "—";
  console.log(`  status:    ${r.status}  —  ${r.statusText}`);
  console.log(`  eta:       ${eta}`);
  if (r.deliveredAt) console.log(`  delivered: ${r.deliveredAt}`);
  console.log(`  location:  ${r.lastLocation ?? "—"}`);
  console.log(`  events:    ${r.events.length}`);
  for (const e of r.events.slice(0, 5)) {
    console.log(`    ${e.timestamp.padEnd(25)} ${e.status.padEnd(16)} ${e.description}${e.location ? ` · ${e.location}` : ""}`);
  }
  if (r.events.length > 5) console.log(`    … ${r.events.length - 5} more`);
  console.log(`  url:       ${r.url}`);
}

let failures = 0;
for (const input of positionals) {
  const number = normalizeTrackingNumber(input);
  const candidates = values.carrier ? [values.carrier as CarrierId] : detectCarriers(number);
  console.log(`\n${number}  →  ${candidates.length ? candidates.join(" / ") : "unrecognized"}`);
  if (values["detect-only"]) continue;
  if (candidates.length === 0) {
    console.log("  can't tell the carrier; pass --carrier");
    failures++;
    continue;
  }

  let done = false;
  for (const id of candidates) {
    const adapter = createAdapter(id, process.env);
    if (!adapter) {
      console.log(`  ${id}: no credentials in .env (${id.toUpperCase()}_CLIENT_ID / _SECRET)`);
      continue;
    }
    try {
      const result = await adapter.track(number);
      console.log(`  carrier:   ${id}`);
      print(result);
      if (values.save) {
        await mkdir("fixtures/live", { recursive: true });
        const path = `fixtures/live/${id}-${number}.json`;
        await writeFile(path, JSON.stringify(result.raw, null, 2));
        console.log(`  saved:     ${path}`);
      }
      done = true;
      break;
    } catch (err) {
      if (err instanceof CarrierError) {
        console.log(`  ${err.message}`);
        if (err.body !== undefined) console.log(`  body: ${JSON.stringify(err.body).slice(0, 600)}`);
      } else {
        console.log(`  ${id}: ${(err as Error).message}`);
      }
    }
  }
  if (!done) failures++;
}

process.exit(failures ? 1 : 0);
