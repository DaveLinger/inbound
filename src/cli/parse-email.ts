// Parse a saved email (.eml) exactly as the Worker would, without saving anything.
//
//   npm run parse -- message.eml            # rules + Claude (if ANTHROPIC_API_KEY is set)
//   npm run parse -- --no-claude message.eml
import Anthropic from "@anthropic-ai/sdk";
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import PostalMime from "postal-mime";
import { extractWithClaude, mergeExtraction } from "../ingest/llm.ts";
import { parseEmail, type InboundEmail } from "../ingest/parse.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { "no-claude": { type: "boolean", default: false } },
});
if (!positionals.length) {
  console.error("usage: npm run parse -- [--no-claude] <file.eml>…");
  process.exit(2);
}

const client = process.env.ANTHROPIC_API_KEY && !values["no-claude"] ? new Anthropic() : undefined;

for (const path of positionals) {
  const mail = await PostalMime.parse(await readFile(path));
  const email: InboundEmail = {
    envelopeFrom: "cli",
    to: "cli",
    fromAddress: mail.from?.address ?? "",
    fromName: mail.from?.name ?? "",
    subject: mail.subject ?? "",
    text: mail.text ?? "",
    html: mail.html ?? "",
    receivedAt: mail.date ? new Date(mail.date) : new Date(),
  };
  const ownerName = process.env.OWNER_NAME;
  let result = parseEmail(email, { ownerName, timeZone: process.env.TIMEZONE });
  console.log(`\n${path}\n  subject: ${email.subject}\n  rules:   ${result.kind} (${result.parser})`);
  if (client && result.kind !== "gmail_verification" && !result.final) {
    const ai = await extractWithClaude(client, email, result, ownerName, (u) =>
      console.log(`  cost:    $${u.costUsd.toFixed(5)} (${u.inputTokens} in, ${u.outputTokens} out)`),
      process.env.TIMEZONE,
    );
    console.log(`  claude:  ${JSON.stringify(ai)}`);
    if (ai) result = mergeExtraction(email, result, ai);
  }
  if (result.verification) console.log(`  verification: ${JSON.stringify(result.verification)}`);
  for (const s of result.shipments) {
    console.log(
      `  → ${s.title ?? "?"} | ${s.carrier ?? "?"} ${s.trackingNumber ?? "(no number)"} | ${s.direction}` +
        `${s.category ? `/${s.category}` : ""} | ${s.status ?? "?"} | eta ${s.etaDate ?? "?"} | ${s.confidence}`,
    );
  }
}
