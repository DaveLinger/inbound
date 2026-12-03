// The Gmail script: a short Google Apps Script that runs in your own Google account every few
// minutes and sends new shipping emails straight to Inbound. It replaces Gmail forwarding plus
// Cloudflare Email Routing, which needs a domain of your own; this needs nothing but the script.
// It holds a send-only key (see gmailToken), never the password.

/** The same mail the README's Gmail filter forwards. */
export const GMAIL_QUERY =
  '{from:ups.com from:fedex.com from:usps.com from:shipment-tracking@amazon.com from:auto-confirm@amazon.com from:order-update@amazon.com from:shipping.amazon.com from:pirateship.com subject:"has shipped" subject:"has been shipped" subject:"on its way" subject:"just shipped" subject:"on the way" subject:"shipment from order" subject:"tracking number" subject:"out for delivery" subject:"has been delivered" subject:"return label" subject:"shipping confirmation" subject:"shipment notification"}';

/** Marks emails the script sent in the Recent emails list and the Settings status. */
export const GMAIL_SCRIPT_SENDER = "gmail-script";

export function gmailScript(endpoint: string, token: string): string {
  const q = (s: string) => JSON.stringify(s);
  return `// Inbound: sends shipping emails from this Gmail account to your Inbound server.
//
// 1. At script.google.com, choose New project and replace everything there with this.
// 2. Choose "setup" in the menu next to Run, then press Run. Allow access when Google asks.
//
// That's all. It checks every 5 minutes from then on. To stop it, delete the project.

const INBOUND_URL = ${q(endpoint)};
const INBOUND_KEY = ${q(token)};
const QUERY = ${q(GMAIL_QUERY)};

function setup() {
  ScriptApp.getProjectTriggers().forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("check").timeBased().everyMinutes(5).create();
  PropertiesService.getScriptProperties().deleteAllProperties();
  check();
}

function check() {
  const props = PropertiesService.getScriptProperties();
  const now = Math.floor(Date.now() / 1000);
  // The first run looks back two days; after that, an hour of overlap so nothing slips past.
  const since = Number(props.getProperty("since")) || now - 2 * 86400;
  const sent = JSON.parse(props.getProperty("sent") || "{}");
  let ok = true;
  const threads = GmailApp.search(QUERY + " after:" + (since - 3600), 0, 50);
  for (const thread of threads) {
    for (const msg of thread.getMessages()) {
      const at = Math.floor(msg.getDate().getTime() / 1000);
      if (at < since - 3600 || sent[msg.getId()]) continue;
      const res = UrlFetchApp.fetch(INBOUND_URL, {
        method: "post",
        contentType: "message/rfc822",
        payload: msg.getRawContent(),
        headers: { "X-Inbound-Key": INBOUND_KEY },
        muteHttpExceptions: true,
      });
      const code = res.getResponseCode();
      if (code >= 200 && code < 300) sent[msg.getId()] = at;
      else {
        console.error("Inbound answered " + code + ": " + res.getContentText().slice(0, 200));
        ok = false;
      }
    }
  }
  // Remember a day of sent emails; move the start forward only when everything got through.
  for (const id in sent) if (sent[id] < now - 86400) delete sent[id];
  props.setProperty("sent", JSON.stringify(sent));
  if (ok) props.setProperty("since", String(now));
}
`;
}
