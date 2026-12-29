// What goes in a tracking number field: a number, or a link to a tracking page. Pure, so the Node
// tests can run it. Done on the server, so every app and the web page read links the same way.
import { passesChecksum } from "./checksum.ts";
import { detectCarriers, normalizeTrackingNumber } from "./detect.ts";
import type { CarrierId } from "./types.ts";

export interface Pasted {
  /** Ready to save; empty when a link has no tracking number in it. */
  number: string;
  /** Carriers the number could belong to, likeliest first. */
  carriers: CarrierId[];
  /** The one its check digit confirms. */
  verified: CarrierId | null;
  link: boolean;
}

const LINK = /https?:\/\/|^\s*(?:[\w-]+\.)+[a-z]{2,}\//i;
/** Link parameters that hold the number: tracknum, trknbr, tLabels, tracking-id, InquiryNumber1… */
const NAMED = /[?&#;]([\w.-]*(?:track|trk|tlabels|inquirynumber|awb|piececode)[\w.-]*)=([^&#\s]+)/gi;

export function readPasted(input: string): Pasted {
  if (!LINK.test(input)) return about(normalizeTrackingNumber(input), null, false);
  const text = decode(input);
  const host = /(?:^|[/.@])(ups|fedex|usps)\.com\b/i.exec(text)?.[1]?.toLowerCase() as CarrierId | undefined;
  // Several numbers in one link: the first.
  const named = [...text.matchAll(NAMED)].flatMap((m) => m[2]!.replace(/\+/g, " ").split(/[,;~|]/)).map(normalizeTrackingNumber);
  const all = [...named, ...text.split(/[^A-Za-z0-9]+/).map((t) => t.toUpperCase())].map((n) => about(n, host ?? null, true));
  return (
    all.find((p) => p.verified) ??
    // Another carrier's number (DHL…), or one without a check digit: only where a link says it's the number.
    all.slice(0, named.length).find((p) => /^[A-Z0-9]{8,40}$/.test(p.number) && p.number.replace(/\D/g, "").length >= 6) ??
    { number: "", carriers: [], verified: null, link: true }
  );
}

function about(number: string, host: CarrierId | null, link: boolean): Pasted {
  const found = number ? detectCarriers(number) : [];
  // FedEx and USPS share some shapes; the site the link is to settles it.
  const carriers = host && found.includes(host) ? [host, ...found.filter((c) => c !== host)] : found;
  return { number, carriers, verified: carriers.find((c) => passesChecksum(c, number)) ?? null, link };
}

/** Undoes %-encoding, twice: a redirect link carries another link inside it. */
function decode(s: string): string {
  for (let i = 0; i < 2; i++) {
    try { s = decodeURIComponent(s); } catch { break; }
  }
  return s;
}
