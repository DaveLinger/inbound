# Client API: Amazon updates from the native apps

The Mac and iPhone apps read Amazon order pages on the device (see PLAN.md, *Amazon tracking from the apps*). The server never fetches amazon.com and never receives cookies or page HTML. It only gets the fields below. Every call uses the same basic auth as the rest of the API (`-u x:$APP_PASSWORD`).

## 1. What to check

`GET /api/client/amazon/queue`

```json
{
  "state": { "value": "signed_in", "detail": null, "updated_at": "2026-12-01T21:38:40Z" },
  "items": [
    {
      "id": "d73f44b5-…",
      "title": "Tools (2 items)",
      "order_number": "113-5555555-6666666",
      "status": "in_transit",
      "eta_date": "2026-12-03",
      "client_checked_at": null,
      "client_error": null,
      "url": "https://www.amazon.com/progress-tracker/package?orderId=113-5555555-6666666&shipmentId=ShipAAA&packageIndex=0"
    }
  ]
}
```

Items are active, undelivered Amazon orders with no carrier number. Least recently checked come first. `url` is the shipment's own tracking page when an email supplied one. Otherwise it's the order page (`/your-orders/order-details?orderID=…`), which lists a "Track package" button for each shipment.

Load pages one at a time, a few seconds apart, with a small cap per run.

## 2. Report each package

`POST /api/shipments/:id/client-update`

```json
{
  "source": "amazon",
  "status": "out_for_delivery",
  "status_text": "Out for delivery",
  "eta_date": "2026-12-01",
  "eta_window": "11:00–15:00",
  "delivered_at": null,
  "title": "Klein Tools Multi-Bit Screwdriver",
  "tracking_number": null,
  "carrier": null,
  "track_url": "https://www.amazon.com/progress-tracker/package?orderId=…&shipmentId=…&packageIndex=0",
  "items": [
    { "name": "DEWALT Titanium Drill Bit Set, 21-Piece, Pilot Point (DW1361)", "quantity": 1, "asin": "B00005RHPD", "image_url": "https://m.media-amazon.com/images/I/….jpg" },
    { "name": "Gorilla Original Gorilla Glue, 4 Ounce Bottle", "quantity": 2 }
  ],
  "events": [
    { "timestamp": "2026-12-01T07:12:00-05:00", "status": "out_for_delivery", "description": "Out for delivery", "location": "Fairmont, WV" }
  ]
}
```

Every field except `source` is optional; send what the page showed.

| Field | Rules |
|---|---|
| `status` | `label_created`, `in_transit`, `out_for_delivery`, `delivered`, `exception`, `unknown` |
| `eta_date` | `YYYY-MM-DD`. Ignored once a carrier has given its own ETA |
| `eta_window` | 24-hour `HH:MM–HH:MM` (a hyphen works too) |
| `delivered_at` | ISO 8601. Implies `status: delivered` |
| `title` | The real item name. Replaces Amazon's category title unless you renamed the package or added it yourself |
| `tracking_number` + `carrier` | Only if Amazon handed the box to UPS, FedEx or USPS. The number must pass its check digit. Inbound attaches it and looks it up right away, and from then on the carrier poller tracks it. A number already tracked elsewhere is skipped and reported back as `skipped` |
| `track_url` | https on amazon.com only |
| `items` | Everything in this shipment, up to 50: `name` (required), `quantity` (1–999, default 1), optional `asin` (10 characters) and `image_url` (https on Amazon's image hosts: `m.media-amazon.com`, `images-na.ssl-images-amazon.com`). Replaces the earlier list. The detail panel shows them with thumbnails, linked to the product page. With no `title`, the package is named after the items: the first name cut at its first `, ` / ` - ` / ` (`, plus "+ N more", e.g. "DEWALT Titanium Drill Bit Set + 1 more". The same rename and added-by-hand rules as `title` apply |
| `events` | Up to 100: ISO `timestamp`, `description`, optional `status` and `location`. Duplicates are ignored |

If the page couldn't be read, send only `{ "source": "amazon", "error": "<reason>" }`:

| `error` | Meaning | What Inbound shows |
|---|---|---|
| `signed_out` | Amazon redirected to sign-in | Dashboard notice: sign in to Amazon in the app |
| `challenge` | A robot check or CAPTCHA. Stop the run; never try to solve it | Same notice, worded for a robot check |
| `unreadable` | The page loaded but the extractor found nothing | "Couldn't read Amazon's page" on the package |
| `not_found` | The order page doesn't list this shipment | Shown on the package |

Any successful read marks the Amazon session `signed_in`, which clears the notice. Invalid input gets a 400 with an `errors` list.

## 3. Session state, without a package

`POST /api/client/amazon/state` with `{ "state": "signed_in" | "signed_out" | "challenge", "detail": "optional note" }`. Use it after the sign-in sheet closes, or when a run stops before reaching any package. The web dashboard reads it from `/api/dashboard` (`amazon`).

# Client API: carrier tracking pages (USPS, UPS, FedEx)

USPS's free API only tracks labels from your own Mailer ID, and UPS refuses personal accounts, so the apps can read the public tracking page instead. When the carrier's API can't track a package (no keys, or refused) and 17TRACK can't either (no key, out of credits, or the carrier won't allow it), the server marks the package `aggregator = 'web'` and stops polling it. Entering that carrier's keys in the app hands its packages back to the API. Order of preference: the carrier's API, then 17TRACK, then the Mac app (checks whenever it's running, window open or not), then the iPhone (while open, plus iOS background refresh).

`GET /api/client/web/queue` → `{ "paused_until": null, "items": [{ "id", "title", "carrier", "tracking_number", "url" }] }`

Only packages that are due are listed: the API poller's cadence, but no more often than every 45 minutes. A device that checks one makes it not due for the others. After a robot check the queue stays empty for 6 hours (`paused_until`).

`POST /api/shipments/:id/web-read` with the page script's raw strings:

```json
{ "url": "…", "title": "…", "eta": "THURSDAY 3 December 2026 by 9:00pm", "summary": "…", "text": "first 5000 characters of the page",
  "steps": [{ "status": "On the Way", "detail": "Arrived at USPS Facility", "location": "PITTSBURGH PA DISTRIBUTION CENTER", "date": "December 2, 2026 2:34 AM" }] }
```

UPS and FedEx also send `headline` (the page's status line) and, in `eta`, the estimated-delivery section (UPS) or the shipment overview (FedEx). The page text goes along only when no scan rows were found. The server reads them (`src/carriers/web-read.ts`), so a wording change on a carrier's site is a server fix. Reply: `{ ok, changed, status, status_text, eta_date, stop }`, or `{ ok: false, error: "challenge" | "not_found" | "unreadable", stop }`. On `stop`, the app ends its run.
