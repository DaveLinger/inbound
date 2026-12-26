// Claude Haiku refinement of the rule-based parse: item names, merchant,
// direction, category and ETA from messy merchant emails. Tracking numbers
// from Claude are kept only if they appear in the email and pass a check digit.
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { passesChecksum } from "../carriers/checksum.ts";
import { detectCarriers, normalizeTrackingNumber } from "../carriers/detect.ts";
import { bodyText, referenceDate, referenceDay, type InboundEmail, type ParseResult, type ParsedShipment } from "./parse.ts";

const MODEL = "claude-haiku-5-5";
// Merchant emails are mostly boilerplate after the first few screens. 40k chars
// (~10k tokens) keeps cost per email well under a cent while covering every
// shipping email we've seen; longer bodies are cut and the cut is noted in the prompt.
const MAX_BODY_CHARS = 40_000;

const ShipmentSchema = z.object({
  tracking_number: z.string().nullable().describe("Exactly as printed in the email, or null if none"),
  carrier: z.enum(["ups", "fedex", "usps", "dhl", "amazon", "ontrac", "other"]).nullable(),
  item_name: z
    .string()
    .nullable()
    .describe("Short human name for what's in the package, e.g. 'Anker USB-C charger'. Null if not stated."),
  merchant: z.string().nullable().describe("Store or person the package is from (inbound) or going to (outbound)"),
  order_number: z.string().nullable(),
  direction: z.enum(["inbound", "outbound"]),
  category: z.enum(["return", "sale", "gift", "warranty", "personal", "other"]).nullable(),
  eta_date: z.string().nullable().describe("YYYY-MM-DD expected delivery date if stated"),
  status: z.enum(["label_created", "in_transit", "out_for_delivery", "delivered", "exception"]).nullable(),
});

const ExtractionSchema = z.object({
  is_shipping_email: z.boolean().describe("True if this email is about a package being shipped, delivered or returned"),
  shipments: z.array(ShipmentSchema),
});

const SYSTEM = `You extract package-tracking facts from emails that a user forwards to their personal package tracker.

Rules:
- One entry per physical package (per tracking number). An order with no tracking number yet is one entry with tracking_number null.
- direction is "outbound" when the user is the one sending the package: a return label, a label they bought, something they sold, a warranty/RMA shipment, or an order the user bought that ships to someone else (a gift: category "gift"). Otherwise "inbound".
- Label services (Pirate Ship, Shippo) also email buyers on a seller's behalf ("Your shipment is on its way!", addressed to the user): those are inbound, and merchant is the seller's name.
- category says why the user is SENDING a package: return, sale (they sold it), gift, warranty, personal. For inbound packages it is null, except "gift" (a gift to the user) or "warranty" (a replacement part). A store's sale or discount is not "sale".
- item_name should describe the item, not the store ("Logitech MX Master 3S", not "Amazon order"). Keep it under 60 characters. Use null rather than guessing.
- Only report tracking numbers that literally appear in the email.
- Dates: the email's received date is given; resolve relative dates ("Thursday", "tomorrow") against it.
- If the email isn't about shipping (marketing, receipts for services, newsletters), set is_shipping_email false and return no shipments.`;

export type ClaudeExtraction = z.infer<typeof ExtractionSchema>;

/** What one call used, and what it cost in US dollars. */
export interface ClaudeUsage {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
}

// Dollars per million tokens. Haiku 5.5 charges five times as much past 100K prompt tokens,
// which MAX_BODY_CHARS keeps us well under, but the math handles it anyway.
const PRICES: Record<string, { input: number; output: number; longInput: number; longOutput: number }> = {
  "claude-haiku-5-5": { input: 0.1, output: 0.5, longInput: 0.5, longOutput: 2.5 },
};

export function usageCost(model: string, u: Anthropic.Usage): ClaudeUsage {
  const read = u.cache_read_input_tokens ?? 0;
  const write = u.cache_creation_input_tokens ?? 0;
  const p = PRICES[model] ?? PRICES[MODEL]!;
  const long = u.input_tokens + read + write > 100_000;
  const inRate = long ? p.longInput : p.input;
  const outRate = long ? p.longOutput : p.output;
  // Cache writes cost 1.25x input, reads 0.1x. Output tokens include thinking.
  const cost = (u.input_tokens * inRate + write * inRate * 1.25 + read * inRate * 0.1 + u.output_tokens * outRate) / 1_000_000;
  return { model, inputTokens: u.input_tokens, outputTokens: u.output_tokens, cacheReadTokens: read, cacheWriteTokens: write, costUsd: cost };
}

/** "Thursday 2026-12-10": the user's own day, so "tomorrow" is counted from the right one. */
const dayName = (ymd: string) => `${new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" })} ${ymd}`;

export async function extractWithClaude(
  client: Anthropic,
  email: InboundEmail,
  hints: ParseResult,
  ownerName?: string,
  onUsage?: (u: ClaudeUsage) => void | Promise<void>,
  timeZone = "America/New_York",
): Promise<ClaudeExtraction | null> {
  let body = bodyText(email);
  let truncatedNote = "";
  if (body.length > MAX_BODY_CHARS) {
    body = body.slice(0, MAX_BODY_CHARS);
    truncatedNote = "\n[Body truncated for length.]";
  }
  const hintNumbers = hints.shipments.map((s) => s.trackingNumber).filter(Boolean);

  const response = await client.messages.parse({
    model: MODEL,
    max_tokens: 4000,
    output_config: { effort: "low", format: zodOutputFormat(ExtractionSchema) },
    system: SYSTEM,
    messages: [
      {
        role: "user",
        content:
          (ownerName ? `The user is ${ownerName}.\n` : "") +
          `Received: ${dayName(referenceDay({ text: "", receivedAt: email.receivedAt }, timeZone))}\n` +
          (referenceDate(email) !== email.receivedAt
            ? `Forwarded by hand; the original was sent ${dayName(referenceDay(email, timeZone))}. Read "today"/"tomorrow" against that date.\n`
            : "") +
          `From: ${email.fromName} <${email.fromAddress}>\n` +
          `Subject: ${email.subject}\n` +
          (hintNumbers.length ? `Tracking numbers found by pattern matching: ${hintNumbers.join(", ")}\n` : "") +
          `\n${body}${truncatedNote}`,
      },
    ],
  });

  // Every answer is billed, refusals and cut-off ones too.
  await onUsage?.(usageCost(MODEL, response.usage));
  if (response.stop_reason === "refusal" || response.stop_reason === "max_tokens") return null;
  return response.parsed_output ?? null;
}

/** Carriers Claude can name that Inbound can't track, and how to show them ("" = unnamed). */
const OTHER_CARRIERS: Record<string, string> = { dhl: "DHL", ontrac: "OnTrac", other: "" };

/** Combines the rule-based result with Claude's extraction. Rules win on facts they're sure of. */
export function mergeExtraction(email: InboundEmail, base: ParseResult, ai: ClaudeExtraction): ParseResult {
  if (!ai.is_shipping_email && base.kind !== "carrier_notice") {
    return { ...base, kind: "unrelated", parser: `${base.parser}+claude`, shipments: [] };
  }
  const haystack = normalizeTrackingNumber(`${bodyText(email)} ${email.html} ${email.subject}`);
  const byNumber = new Map(base.shipments.filter((s) => s.trackingNumber).map((s) => [s.trackingNumber!, s]));
  const out: ParsedShipment[] = [];

  for (const a of ai.shipments) {
    let n = a.tracking_number ? normalizeTrackingNumber(a.tracking_number) : undefined;
    const carrier = n ? detectCarriers(n).find((c) => passesChecksum(c, n!)) : undefined;
    // A carrier Inbound can't track (DHL, OnTrac…): keep the number if it's really in the email, as
    // an "other" package to follow by hand. UPS/FedEx/USPS numbers must pass their check digit.
    const otherName = !carrier && n && haystack.includes(n) && /\d/.test(n) && n.length >= 8 ? OTHER_CARRIERS[a.carrier ?? ""] : undefined;
    if (n && (!haystack.includes(n) || !carrier) && otherName === undefined) n = undefined; // not verifiable: drop the number
    // A number-less entry lines up with the rules' number-less placeholder, if any.
    const prev = n ? byNumber.get(n) : base.shipments.find((s) => !s.trackingNumber);
    if (n) byNumber.delete(n);
    // A wrong "delivered" ends tracking, so the rules' reading of one stands only if Claude agrees.
    const notDelivered = prev?.status === "delivered" && !!a.status && a.status !== "delivered";

    out.push({
      trackingNumber: n,
      carrier: prev?.carrier ?? carrier,
      ...(otherName && !prev?.carrier ? { carrierName: otherName || undefined } : {}),
      title: a.item_name ?? prev?.title ?? a.merchant ?? undefined,
      // A gift's recipient comes from the rules; Claude tends to name the store instead.
      merchant: prev?.category === "gift" && prev.merchant ? prev.merchant : (a.merchant ?? prev?.merchant),
      orderNumber: a.order_number ?? prev?.orderNumber,
      // A gift the rules spotted (shipping to someone else) stays a gift.
      direction: prev?.category === "gift" ? "outbound" : a.direction,
      // Inbound packages only carry "gift" or "warranty"; return/sale describe things the user ships.
      category:
        prev?.category === "gift"
          ? "gift"
          : a.direction === "inbound" && a.category !== "gift" && a.category !== "warranty"
          ? undefined
          : (a.category ?? prev?.category),
      status: (notDelivered ? undefined : prev?.status) ?? a.status ?? undefined,
      statusText: notDelivered ? undefined : prev?.statusText,
      trackUrl: prev?.trackUrl,
      etaDate: prev?.etaDate ?? (a.eta_date && /^\d{4}-\d{2}-\d{2}$/.test(a.eta_date) ? a.eta_date : undefined),
      confidence: n && a.item_name ? "high" : n ? "medium" : "low",
    });
  }
  // Numbers the rules found but Claude didn't mention are still real, except weak guesses (a bare
  // number with no tracking label or carrier link) when Claude already named the email's real one.
  const claudeNamedOne = out.some((s) => s.trackingNumber);
  out.push(...[...byNumber.values()].filter((s) => !(claudeNamedOne && s.confidence === "low")));

  // Drop a number-less placeholder when real numbers exist.
  const withNumbers = out.filter((s) => s.trackingNumber);
  return {
    kind: base.kind === "unrelated" ? "merchant" : base.kind,
    parser: `${base.parser}+claude`,
    verification: base.verification,
    shipments: withNumbers.length ? withNumbers : out.slice(0, 1),
  };
}
