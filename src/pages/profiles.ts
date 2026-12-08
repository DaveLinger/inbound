// Page profiles: what the apps' page reader pulls off each kind of page. Data only (selectors,
// patterns and field names). The reader built into the apps applies them; it never runs code from
// here. See docs/page-profiles.md.

/** Where a field's text comes from. A list is tried in order; the first non-empty one wins. */
export type FieldSpec =
  /** A CSS selector: that element's text. Inside a row, searched within the row. */
  | string
  | {
      sel?: string;
      /** The matched element's parent instead (a label whose section holds the value). */
      parent?: boolean;
      /** Only this line of the element's text (0 = first). Without `sel`, the row element's own lines. */
      line?: number;
      /** An attribute instead of the text. */
      attr?: string;
    }
  /** A regular expression over the page's visible text: the match, plus `before` characters ahead of it. */
  | { match: string; flags?: string; before?: number }
  /** The first line of the page's visible text that matches, if it's shorter than `maxLen`. */
  | { lineMatch: string; flags?: string; maxLen?: number };

export type Field = FieldSpec | FieldSpec[];

export interface RowSpec {
  /** Rows are the elements this selector finds, in page order. */
  sel?: string;
  /** Skip rows that also match this. */
  not?: string;
  /** Some of `sel`'s matches are date headers, not rows: their text goes into `headerField` of the rows after them. */
  header?: string;
  headerField?: string;
  /** Rows as numbered ids instead of elements: row i exists while `exists` (with {i}) matches. Field selectors use {i} too. */
  indexed?: { from: number; max: number; exists: string };
  fields: Record<string, Field>;
  /** Rows inside each row (a day with several scans). Child rows get the parent's fields too. */
  rows?: RowSpec;
}

export interface ItemSpec {
  /** Product links. */
  links: string;
  /** Pulls the product id out of a link's href (first group). */
  asin: string;
  /** When the page has these containers, only links inside them count. */
  within?: string;
  /** Skip links with an ancestor whose id or class matches this pattern (ads, recommendations). */
  skipAncestors?: string;
  /** Skip links whose href matches this pattern. */
  skipHref?: string;
  /** Skip links whose name matches this pattern. */
  skipName?: string;
  /** Skip links inside an element matching this selector. */
  skipClosest?: string;
}

export interface PageProfile {
  id: string;
  /** Raised whenever the profile changes. */
  version: number;
  /** Which of the server's parsers reads the result. */
  parser: "usps" | "ups" | "fedex" | "amazon";
  /** Pages it's for: the hostname ends with `host`, and the path matches `path` if given. */
  match: { host: string; path?: string };
  fields?: Record<string, Field>;
  rows?: RowSpec;
  items?: ItemSpec;
  /** name → selector for a link whose href is wanted. */
  links?: Record<string, string>;
  /**
   * Buttons to press before reading (a "details" button). Only on carrier sites: the apps refuse
   * to press anything on a page where you're signed in.
   */
  press?: { sel?: string; text?: string; among?: string; unless?: string }[];
  /** A page that isn't the one asked for: a sign-in page, a robot check. Checked on the device. */
  walls?: { kind: "signed_out" | "challenge" | "not_found"; url?: string; text?: string; flags?: string }[];
  /** When the read is worth sending: some rows, one of these fields, or text matching this. */
  ready?: { rows?: boolean; fields?: string[]; text?: string };
  /** With no rows, send this much of the page's visible text (to tell a robot check from "not found"). Never on signed-in pages. */
  textWhenNoRows?: number;
  /** A link (a `links` name) to read next in the same job, with the profile that matches it. */
  follow?: string;
}

// ---- USPS, UPS, FedEx: carrier tracking pages, no sign-in. ----

const CARRIER_DONE = "status not available|not yet in system|could not locate|unable to retrieve|not found|access denied|request unsuccessful|captcha";

export const usps: PageProfile = {
  id: "usps",
  version: 1,
  parser: "usps",
  match: { host: "usps.com" },
  rows: {
    sel: ".tb-step",
    not: ".toggle-history-container",
    fields: { status: ".tb-status", detail: ".tb-status-detail", location: ".tb-location", date: ".tb-date" },
  },
  fields: { eta: [".eta_wrap", ".expected_delivery"], summary: ".statusSummaryText" },
  ready: { rows: true, text: CARRIER_DONE },
  textWhenNoRows: 3000,
};

export const ups: PageProfile = {
  id: "ups",
  version: 1,
  parser: "ups",
  match: { host: "ups.com" },
  press: [{ sel: "#showDetailButton", unless: "#shipProg_act_Date0" }],
  rows: {
    indexed: { from: 0, max: 200, exists: "#shipProg_act_Date{i}" },
    fields: {
      date: "#shipProg_act_Date{i}",
      time: "#shipProg_act_Time{i}",
      status: "#shipProg_act_Milestone{i}",
      detail: "#shipProg_act_ActivityScan{i}",
      location: "#shipProg_act_Location{i}",
    },
  },
  fields: { headline: "#stApp_nameKey", eta: ["#estimatedDeliverySection", { sel: "#st_App_EstDelLabel", parent: true }] },
  ready: { rows: true, text: CARRIER_DONE },
  textWhenNoRows: 3000,
};

export const fedex: PageProfile = {
  id: "fedex",
  version: 1,
  parser: "fedex",
  match: { host: "fedex.com" },
  press: [{ text: "view more details", among: "button, a", unless: "tr.travel-history-table__row" }],
  rows: {
    sel: "tr.travel-history-table__row",
    fields: { day: ".travel-history-table__scan-event-date" },
    rows: { sel: ".travel-history__scan-event", fields: { time: { line: 0 }, detail: { line: 1 }, location: { line: 2 } } },
  },
  fields: { eta: { match: "Shipment overview[\\s\\S]{0,600}" } },
  ready: { rows: true, text: CARRIER_DONE },
  textWhenNoRows: 3000,
};

// ---- Amazon: signed in, so no presses and no page text; only the pieces below leave the device. ----

const AMAZON_WALLS: PageProfile["walls"] = [
  { kind: "challenge", url: "/errors/validatecaptcha|/ap/cvf|/ap/challenge", flags: "i" },
  { kind: "signed_out", url: "/ap/signin|/ap/mfa", flags: "i" },
  { kind: "challenge", text: "enter the characters you see below|solve this puzzle|verify it.s you[\\s\\S]{0,400}puzzle", flags: "i" },
];

/** "Arriving Thursday", "Delivered today": the headline, when the page has no status element. */
const STATUS_LINE = "^(Arriving|Now arriving|Now expected|Expected|Delivered|Out for delivery|Shipped|Ordered|Not yet shipped|Preparing for shipment|Delayed|Running late|Delivery attempted|Undeliverable|Package was damaged|In transit)\\b";

const AMAZON_FIELDS: Record<string, Field> = {
  primary: ["#primaryStatus", '[data-testid="primary-status"]', ".pt-promise-main-slot", ".milestone-primaryMessage", ".pt-status-main", "#shipment-top-row h1"],
  secondary: ["#secondaryStatus", '[data-testid="secondary-status"]', ".pt-promise-details-slot", ".milestone-secondaryMessage"],
  statusLine: { lineMatch: STATUS_LINE, flags: "i", maxLen: 80 },
  /** A box handed to a carrier: the number and the 200 characters before it, where the carrier is named. */
  handoff: { match: "tracking (?:id|number)\\s*:?\\s*[A-Z0-9]{8,34}", flags: "i", before: 200 },
};

const AMAZON_ITEMS: ItemSpec = {
  links: 'a[href*="/dp/"], a[href*="/gp/product/"]',
  asin: "/(?:dp|gp/product)/([A-Z0-9]{10})",
  within: '[data-component="purchasedItems"]',
  skipAncestors: "rhf|recommend|carousel|similar|sims|p13n|buy-?again|sponsored|ad-feedback|ad-placement|\\bape[-_]|safeframe",
  skipHref: "sspa|pd_rd|pf_rd|ref_?=(?:pd_|sims|rhf|psdc)",
  skipName: "^(sponsored|advertisement|ad\\b)",
  skipClosest: '[aria-label^="Sponsored" i], [data-ad-placement], [class*="ad-feedback"]',
};

const AMAZON_ROWS: RowSpec = {
  sel: '.tracking-event-date-header, [data-testid="tracking-event-date-header"], .tracking-event-row, [data-testid="tracking-event-row"]',
  header: '.tracking-event-date-header, [data-testid="tracking-event-date-header"]',
  headerField: "day",
  fields: {
    time: '.tracking-event-time, [data-testid="tracking-event-time"]',
    message: '.tracking-event-message, [data-testid="tracking-event-message"]',
    location: '.tracking-event-location, [data-testid="tracking-event-location"]',
  },
};

/** One box's tracking page. */
export const amazonTracker: PageProfile = {
  id: "amazon-tracker",
  version: 1,
  parser: "amazon",
  match: { host: "amazon.com", path: "/progress-tracker/" },
  walls: AMAZON_WALLS,
  fields: AMAZON_FIELDS,
  rows: AMAZON_ROWS,
  items: AMAZON_ITEMS,
  ready: { rows: true, fields: ["primary"] },
};

/** An order's page: its items, then its "Track package" link for the box's own page. */
export const amazonOrder: PageProfile = {
  id: "amazon-order",
  version: 1,
  parser: "amazon",
  match: { host: "amazon.com" },
  walls: AMAZON_WALLS,
  fields: AMAZON_FIELDS,
  rows: AMAZON_ROWS,
  items: AMAZON_ITEMS,
  links: { trackLink: 'a[href*="progress-tracker/package"]' },
  ready: { rows: true, fields: ["primary"] },
  follow: "trackLink",
};

/** Most specific first: the first profile that matches a URL is the one used. */
export const PROFILES: PageProfile[] = [amazonTracker, amazonOrder, usps, ups, fedex];

export function profileById(id: string): PageProfile | undefined {
  return PROFILES.find((p) => p.id === id);
}

/** The profile for a page, by its address. */
export function profileForUrl(url: string): PageProfile | undefined {
  let u: URL;
  try { u = new URL(url); } catch { return undefined; }
  const host = u.hostname.toLowerCase();
  return PROFILES.find((p) => {
    const h = p.match.host.toLowerCase();
    if (host !== h && !host.endsWith("." + h)) return false;
    return !p.match.path || new RegExp(p.match.path, "i").test(u.pathname + u.search);
  });
}

/** For ETags: changes whenever any profile's id or version does. */
export function profilesTag(list: PageProfile[] = PROFILES): string {
  return `"p-${list.map((p) => `${p.id}.${p.version}`).join("-")}"`;
}
