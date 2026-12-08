// Check-digit validation, used to tell real tracking numbers apart from order
// numbers, phone numbers and the like when scanning email text.
import type { CarrierId } from "./types.ts";

function digits(s: string): number[] {
  return [...s].map(Number);
}

/** UPS 1Z: alternate weights 1/2 over chars 3–17; letters map to (code − 63) mod 10. */
export function validUps1Z(n: string): boolean {
  if (!/^1Z[0-9A-Z]{16}$/.test(n)) return false;
  let sum = 0;
  [...n.slice(2, 17)].forEach((c, i) => {
    const v = /\d/.test(c) ? Number(c) : (c.charCodeAt(0) - 63) % 10;
    sum += i % 2 ? v * 2 : v;
  });
  return (10 - (sum % 10)) % 10 === Number(n[17]);
}

/** Mod-10 with weights 3,1 from the right (USPS IMpb, FedEx Ground 15/20/22). */
export function validMod10(n: string): boolean {
  if (!/^\d+$/.test(n)) return false;
  const d = digits(n);
  const check = d.pop()!;
  let sum = 0;
  d.reverse().forEach((v, i) => (sum += v * (i % 2 ? 1 : 3)));
  return (10 - (sum % 10)) % 10 === check;
}

/** FedEx Express 12-digit: weights 1,3,7 from the right, sum mod 11 mod 10. */
export function validFedex12(n: string): boolean {
  if (!/^\d{12}$/.test(n)) return false;
  const d = digits(n);
  const check = d.pop()!;
  let sum = 0;
  d.reverse().forEach((v, i) => (sum += v * [1, 3, 7][i % 3]!));
  return (sum % 11) % 10 === check;
}

/** S10 international (e.g. EA123456789US): weights 8,6,4,2,3,5,9,7. */
export function validS10(n: string): boolean {
  const m = /^[A-Z]{2}(\d{8})(\d)[A-Z]{2}$/.exec(n);
  if (!m) return false;
  const w = [8, 6, 4, 2, 3, 5, 9, 7];
  const sum = digits(m[1]!).reduce((s, v, i) => s + v * w[i]!, 0);
  let c = 11 - (sum % 11);
  if (c === 10) c = 0;
  if (c === 11) c = 5;
  return c === Number(m[2]);
}

/** True when the number passes the check digit for that carrier's formats. */
export function passesChecksum(carrier: CarrierId, n: string): boolean {
  switch (carrier) {
    case "ups":
      return n.startsWith("1Z") ? validUps1Z(n) : false;
    case "fedex":
      if (n.length === 12) return validFedex12(n);
      if (n.length === 15) return validMod10(n);
      // Ground Economy (formerly SmartPost): a USPS package number without its "92" channel, so its
      // check digit only works with the 92 put back. Any other 20 digits is someone else's number.
      if (n.length === 20) return /^(6129|7489)/.test(n) && validMod10("92" + n);
      // A "96" Ground barcode carries the 15-digit tracking number at its end; that's what's checked.
      if (n.length === 22) return n.startsWith("96") ? validMod10(n.slice(-15)) : validMod10(n);
      if (n.length === 34) return validMod10(n.slice(-12)) || validFedex12(n.slice(-12));
      return false;
    case "usps":
      if (/^[A-Z]{2}\d{9}[A-Z]{2}$/.test(n)) return validS10(n);
      if (n.startsWith("420")) return uspsWithoutRouting(n) !== undefined;
      return validMod10(n);
  }
}

/**
 * The number to track, for a number that passed `passesChecksum`: a scanned label barcode becomes
 * the tracking number it carries (USPS without its "420" + ZIP routing, FedEx's "96" Ground barcode
 * as its last 15 digits, FedEx's 34-digit barcode as its last 12). Anything else comes back as is.
 */
export function trackingNumberFor(carrier: CarrierId, n: string): string {
  if (carrier === "usps") return uspsWithoutRouting(n) ?? n;
  if (carrier === "fedex") {
    if (/^96\d{20}$/.test(n)) return n.slice(-15);
    if (/^\d{34}$/.test(n) && validFedex12(n.slice(-12))) return n.slice(-12);
  }
  return n;
}

/**
 * A USPS label barcode can start with "420" and the delivery ZIP (5 digits, or ZIP+4) ahead of
 * the tracking number. Returns the tracking number without that prefix: whichever ZIP length
 * leaves a number that passes the check digit.
 */
export function uspsWithoutRouting(n: string): string | undefined {
  if (!n.startsWith("420")) return undefined;
  for (const zip of [5, 9]) {
    const rest = n.slice(3 + zip);
    if (/^9\d{19,25}$/.test(rest) && validMod10(rest)) return rest;
  }
  return undefined;
}
