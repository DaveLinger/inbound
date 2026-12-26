// Reading "delivered" in a sentence. Emails and tracking pages also use the word for what hasn't
// happened: "will be delivered tomorrow", "could not be delivered", "hasn't been delivered yet".

/** Phrases where "delivered" is still to come, conditional, or didn't happen. */
const NOT_DELIVERED: RegExp[] = [
  // "another update when it's been delivered", "if your package was delivered to the wrong place"
  /\b(?:when|once|after|until|before|if)\b[^.\n]{0,30}\bdelivered\b/gi,
  // "will be delivered", "scheduled to be delivered", "could not be safely delivered", "is being delivered"
  /\b(?:be|being|gets?|getting)\s+(?:[\w'’]+\s+){0,2}?delivered\b/gi,
  // "not delivered", "has not yet been delivered", "hasn't been delivered"
  /(?:\b(?:not|never)|n['’]t)\s+(?:(?:yet|been|successfully|fully)\s+){0,3}delivered\b/gi,
];

/** `text` with those phrases cut out, so any "delivered" left means it was. */
export function withoutPendingDelivery(text: string): string {
  return NOT_DELIVERED.reduce((s, re) => s.replace(re, " "), text);
}

/** Whether the text says the package was delivered. */
export function saysDelivered(text: string): boolean {
  return /\bdelivered\b/i.test(withoutPendingDelivery(text));
}

/** Whether the text says a delivery was tried and didn't work. */
export function saysDeliveryFailed(text: string): boolean {
  return /\b(?:could\s+not|couldn['’]t|(?:was|were)\s+(?:not\s+able|unable)\s+to)\s+be\s+(?:[\w'’]+\s+)?delivered\b/i.test(
    text.replace(/\bif\b[^.\n]*/gi, " "),
  );
}
