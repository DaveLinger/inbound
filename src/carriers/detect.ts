import type { CarrierId } from "./types.ts";

export function normalizeTrackingNumber(input: string): string {
  return input.replace(/[\s-]/g, "").toUpperCase();
}

/**
 * Best-guess carrier from the number's shape. FedEx and USPS share some
 * lengths, so this returns candidates in likelihood order; callers try them
 * in turn (or let the user override).
 */
export function detectCarriers(input: string): CarrierId[] {
  const n = normalizeTrackingNumber(input);

  if (/^1Z[0-9A-Z]{16}$/.test(n)) return ["ups"];
  // Freight / Mail Innovations. UPS puts no letter but T before ten digits (K… belongs to others).
  if (/^(T\d{10}|\d{9})$/.test(n)) return ["ups"];

  // USPS: 420+ZIP routing prefix, S10 international, IMpb 20–22 digits with 9x prefix.
  if (/^420\d{5}(\d{4})?9\d{19,25}$/.test(n)) return ["usps"];
  if (/^[A-Z]{2}\d{9}US$/.test(n)) return ["usps"];
  if (/^9[1-5]\d{18,20}$/.test(n)) return ["usps", "fedex"]; // FedEx Ground Economy also uses 92/96…
  if (/^9[2-5]\d{24}$/.test(n)) return ["usps"]; // 26-digit IMpb (including UPS Ground Saver's 9261…)
  if (/^82\d{8}$/.test(n)) return ["usps"];

  // FedEx: 12 (Express), 15 (Ground), 20, 22 (SmartPost/Ground Economy), 34 (barcode).
  if (/^\d{12}$|^\d{15}$/.test(n)) return ["fedex"];
  if (/^96\d{20}$|^\d{34}$/.test(n)) return ["fedex"];
  if (/^\d{20}$|^\d{22}$/.test(n)) return ["fedex", "usps"];

  return [];
}
