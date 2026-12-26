// Cloudflare Email Worker handler: forwarded shipping emails → shipments.
import Anthropic from "@anthropic-ai/sdk";
import PostalMime from "postal-mime";
import { extractWithClaude, mergeExtraction } from "../ingest/llm.ts";
import { amazonShipmentId, bodyText, parseEmail, type InboundEmail, type ParseResult } from "../ingest/parse.ts";
import {
  applyEmailUpdate,
  attachTrackingNumber,
  createShipment,
  findByOrderNumber,
  findByTracking,
  findLabelAwaitingNumber,
  emailSeen,
  logEmail,
  recordAiUsage,
  OWNER,
  type Uid,
} from "./db.ts";
import type { Env } from "./env.ts";
import { notifyChanges } from "./notify.ts";
import { saveSettings, withSettings } from "./settings.ts";
import { personByAddress } from "./people.ts";

export interface IngestOutcome {
  outcome: "created" | "updated" | "ignored" | "rejected" | "verification" | "error" | "duplicate";
  emailId: string;
  result?: ParseResult;
  shipmentIds: string[];
  reason?: string;
}

/**
 * Accepts mail only when it was forwarded by the configured Gmail account.
 * Gmail auto-forwarding rewrites the envelope sender to an SRS-style
 * `<user>+caf_=<dest>@gmail.com` address, so the forwarder's local part
 * appears at the start of the envelope sender.
 */
export function isTrustedSender(envelopeFrom: string, forwarder: string | undefined, fromAddress: string): boolean {
  const env = envelopeFrom.toLowerCase();
  // Gmail's own forwarding-confirmation message comes straight from Google, before anyone has
  // said which address forwards to them (it's what fills that in).
  if (fromAddress.toLowerCase() === "forwarding-noreply@google.com" && env.endsWith("@google.com")) return true;
  if (!forwarder) return false;
  const f = forwarder.toLowerCase();
  const [local, domain] = f.split("@");
  if (env === f) return true;
  if (domain && env.endsWith(`@${domain}`) && env.startsWith(`${local}+caf_`)) return true;
  return false;
}

export async function parseRawEmail(raw: ArrayBuffer | ReadableStream | string, envelopeFrom: string, to: string): Promise<InboundEmail> {
  const mail = await PostalMime.parse(raw);
  return {
    envelopeFrom,
    to,
    fromAddress: mail.from?.address ?? "",
    fromName: mail.from?.name ?? "",
    subject: mail.subject ?? "",
    text: mail.text ?? "",
    html: mail.html ?? "",
    receivedAt: mail.date && !Number.isNaN(Date.parse(mail.date)) ? new Date(mail.date) : new Date(),
    messageId: mail.messageId?.replace(/^<|>$/g, "").trim() || undefined,
  };
}

/** Rules, then Claude when it can help. Saves nothing; the dry-run endpoint uses it directly. */
export async function analyzeEmail(env: Env, uid: Uid, email: InboundEmail): Promise<ParseResult> {
  let result = parseEmail(email, { ownerName: env.OWNER_NAME, timeZone: env.TIMEZONE });
  if (result.kind === "gmail_verification") return result;

  // Claude refines everything except clearly unrelated mail with no tracking numbers.
  const worthAsking = !result.final && (result.kind !== "unrelated" || /ship|track|deliver|order/i.test(email.subject));
  if (env.ANTHROPIC_API_KEY && worthAsking) {
    try {
      const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
      const ai = await extractWithClaude(client, email, result, env.OWNER_NAME, (u) =>
        recordAiUsage(env.DB, uid, "email", u).catch((e) => console.error("recording AI usage failed", e)),
        env.TIMEZONE,
      );
      if (ai) result = mergeExtraction(email, result, ai);
    } catch (err) {
      // Rule-based result still stands; note the failure for debugging.
      console.error("Claude extraction failed", err);
      result = { ...result, parser: `${result.parser}+claude_failed` };
    }
  }
  return result;
}

interface IngestOptions {
  skipSenderCheck?: boolean;
  /** Skip an email already read (same Message-ID). Replays for testing leave it off. */
  dedupe?: boolean;
}

/** How far one email got, so trying again doesn't pay Claude twice or add a package twice. */
interface Progress {
  emailId: string;
  result?: ParseResult;
  /** The package each of the result's shipments became, in order. */
  ids: string[];
  created: boolean;
}

/** Waits between tries when reading an email fails, in milliseconds. */
const RETRY_WAITS = [1_000, 5_000];

/**
 * Reads an email into packages. A failure (usually the database for a moment) is tried again; if
 * it still fails, the email is listed in Recent emails as an error and this throws.
 * `env` is that person's (withSettings for `uid`): their forwarder, name and keys.
 */
export async function ingestEmail(env: Env, uid: Uid, email: InboundEmail, opts: IngestOptions = {}, waits = RETRY_WAITS): Promise<IngestOutcome> {
  const progress: Progress = { emailId: crypto.randomUUID(), ids: [], created: false };
  try {
    return await retrying(() => tryIngest(env, uid, email, opts, progress), waits);
  } catch (err) {
    await logEmail(env.DB, uid, {
      id: progress.emailId,
      envelopeFrom: email.envelopeFrom,
      fromHeader: `${email.fromName} <${email.fromAddress}>`,
      subject: email.subject,
      textBody: bodyText(email),
      parseKind: progress.result?.parser,
      parseResult: { ...progress.result, reason: err instanceof Error ? err.message : String(err) },
      outcome: "error",
      messageId: email.messageId,
    }).catch((e) => console.error("recording the failed email failed too", e));
    throw err;
  }
}

async function retrying<T>(fn: () => Promise<T>, waits = RETRY_WAITS): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i >= waits.length) throw err;
      console.error("email: trying again", err);
      await new Promise((r) => setTimeout(r, waits[i]));
    }
  }
}

async function tryIngest(env: Env, uid: Uid, email: InboundEmail, opts: IngestOptions, progress: Progress): Promise<IngestOutcome> {
  const { emailId, ids } = progress;
  if (opts.dedupe && email.messageId && (await emailSeen(env.DB, uid, email.messageId)))
    return { outcome: "duplicate", emailId, shipmentIds: [], reason: "already read" };
  const log = (outcome: IngestOutcome["outcome"], result?: ParseResult, extra?: Record<string, unknown>) =>
    logEmail(env.DB, uid, {
      id: emailId,
      envelopeFrom: email.envelopeFrom,
      fromHeader: `${email.fromName} <${email.fromAddress}>`,
      subject: email.subject,
      textBody: bodyText(email),
      parseKind: result?.parser,
      parseResult: result ? { ...result, ...extra } : extra,
      outcome,
      messageId: email.messageId,
    });

  if (!opts.skipSenderCheck && !isTrustedSender(email.envelopeFrom, env.FORWARDER, email.fromAddress)) {
    await log("rejected", undefined, { reason: "untrusted sender" });
    return { outcome: "rejected", emailId, shipmentIds: [], reason: "untrusted sender" };
  }

  const result = (progress.result ??= await analyzeEmail(env, uid, email));
  if (result.kind === "gmail_verification") {
    // The apps and the web page show the code and link until forwarding works (pendingGmailConfirmation).
    console.log("Gmail forwarding verification", result.verification);
    await log("verification", result);
    // Gmail names the address asking to forward. Someone who hasn't said where their mail comes
    // from would otherwise have every forwarded email turned away.
    const forwarder = result.verification?.forwarder;
    if (forwarder && !env.FORWARDER) {
      await saveSettings(env, uid, { forwarder }).catch((e) => console.error("saving forwarder failed", e));
    }
    return { outcome: "verification", emailId, result, shipmentIds: [] };
  }

  if (result.kind === "unrelated" || result.shipments.length === 0) {
    await log("ignored", result);
    return { outcome: "ignored", emailId, result, shipmentIds: [] };
  }

  for (const p of result.shipments.slice(ids.length)) {
    let existing = p.trackingNumber
      ? await findByTracking(env.DB, uid, p.trackingNumber)
      : p.orderNumber
        ? await findByOrderNumber(env.DB, uid, p.orderNumber, amazonShipmentId(p.trackUrl))
        : null;
    // A tracking email for a label we already know about (from its receipt) fills in the number.
    // A label you bought to yourself is waiting under your own name.
    const labelFor = p.direction === "outbound" ? p.merchant : result.parser === "pirateship-to-me" ? env.OWNER_NAME : undefined;
    if (!existing && p.trackingNumber && labelFor) {
      const label = await findLabelAwaitingNumber(env.DB, uid, labelFor, p.direction);
      if (label) existing = await attachTrackingNumber(env.DB, uid, label.id, p.carrier ?? null, p.trackingNumber);
    }
    if (existing) {
      await applyEmailUpdate(env.DB, existing, p, emailId);
      ids.push(existing.id);
      continue;
    }
    // Carrier notices about a number we don't track yet still create an entry:
    // that's how UPS My Choice / Informed Delivery packages get in.
    const s = await createShipment(env.DB, uid, {
      title: p.title ?? p.merchant ?? p.trackingNumber ?? "Package",
      carrier: p.carrier ?? null,
      carrierName: p.carrierName ?? null,
      trackingNumber: p.trackingNumber ?? null,
      direction: p.direction,
      category: p.category ?? null,
      merchant: p.merchant ?? null,
      orderNumber: p.orderNumber ?? null,
      status: p.status ?? "unknown",
      statusText: p.statusText ?? null,
      etaDate: p.etaDate ?? null,
      etaSource: "email",
      needsReview: needsReview(p),
      createdVia: "email",
      sourceEmailId: emailId,
      carrierUrl: p.trackUrl ?? null,
    });
    ids.push(s.id);
    progress.created = true;
  }

  const outcome = progress.created ? "created" : "updated";
  await log(outcome, result);
  return { outcome, emailId, result, shipmentIds: ids };
}

/**
 * Worth a second look: a tracking number the parser only guessed at (no "tracking" label or
 * carrier link near it). A missing number isn't: Amazon's emails never carry one, and the apps
 * fill it in from Amazon.
 */
export function needsReview(p: { confidence: string; trackingNumber?: string | null }): boolean {
  return p.confidence === "low" && !!p.trackingNumber;
}

/**
 * Whose forwarding address this is: someone added to the server, or the owner (their saved
 * address, or any address when none is set, as on a fresh server). Null rejects the email.
 */
export async function recipientUser(env: Env, to: string): Promise<Uid | null> {
  const person = await personByAddress(env.DB, to);
  if (person !== null) return person;
  const owner = await withSettings(env, OWNER);
  if (!owner.INGEST_ADDRESS || to.toLowerCase() === owner.INGEST_ADDRESS.toLowerCase()) return OWNER;
  return null;
}

/** Cloudflare `email` handler entry point. */
export async function handleEmail(message: ForwardableEmailMessage, rawEnv: Env): Promise<void> {
  const uid = await retrying(() => recipientUser(rawEnv, message.to));
  if (uid === null) {
    message.setReject("Unknown recipient");
    return;
  }
  const env = await withSettings(rawEnv, uid);
  try {
    const email = await parseRawEmail(message.raw, message.from, message.to);
    const r = await ingestEmail(env, uid, email, { dedupe: true });
    console.log(`email ${r.emailId}: ${r.outcome}`, r.shipmentIds);
    if (r.outcome === "created" || r.outcome === "updated") await notifyChanges(env).catch((e) => console.error("notify", e));
  } catch (err) {
    // Never bounce back to Gmail (it would disable forwarding). Recent emails lists it as an error.
    console.error("email not read", err);
  }
}
