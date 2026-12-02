# Inbound: a Deliveries replacement (research notes and draft plan)

_Drafted 2026-12-01_

## 1. What we're replacing

Junecloud's **Deliveries** (Mac + iOS) does two things that matter here:

1. **Email ingest.** A per-user forwarding address. Shipping-confirmation emails sent to it become tracked items, with the item name pre-filled.
2. **Tracking UI.** A sortable list showing name, latest status, and days until delivery. Selecting an item shows a detail pane with a map, events, and actions (Mark Delivered, Edit, View Online). Push notifications fire on status changes. Data syncs between devices through iCloud or Junecloud Sync.

**What broke:** FedEx blocked third-party trackers in April 2022, and UPS followed. Junecloud's status page still says UPS and FedEx tracking is unavailable in the app, and the workaround is the "View Online" button. Only USPS (and some smaller carriers) still update on their own.

**Why we can fix it for ourselves:** both carriers block *aggregators* scraping on behalf of thousands of users. They do give free developer API access to an individual with their own account, for tracking their own packages. At our volume (one household, perhaps 20–50 active packages) we stay far below every quota.

## 2. Carrier data sources

| Carrier | API | Auth | Limits / cost | Notes |
|---|---|---|---|---|
| **UPS** | Tracking API (`/api/track/v1/details/{inquiryNumber}`) on developer.ups.com | OAuth2 client-credentials (client ID + secret from a developer app) | Free dev tier; personal volume is trivial | Needs a ups.com profile. A UPS account number may be needed to create the app (free to get). UPS also publishes an **official MCP server** (`UPS-API/ups-mcp`, MIT, `track_package` tool), useful as a reference implementation. |
| **FedEx** | Track API (now "Basic Integrated Visibility") on developer.fedex.com | OAuth2 client-credentials | **100K calls/day** default; 1,400 per 10s | Needs a FedEx account number (free to open). Track must be in its **own project**. You accept a "won't sell or distribute" license, which fits a personal app. **Push webhooks** exist for US accounts, but they need a public HTTPS endpoint. |
| **USPS** | New USPS APIs (Tracking v3.x) on developers.usps.com | OAuth2 | Check quotas in the portal | Old Web Tools was **retired 2026-01-25**, so this has to be the new platform anyway. |
| **Fallback** | Ship24 / Parcels App / AfterShip | API key | Ship24 free tier ≈ 10 shipments/mo; paid from about $19/mo | Only for odd carriers (DHL eCommerce, OnTrac, LaserShip, Amazon Logistics). Amazon Logistics has no public API, so Amazon packages show "Amazon status from email" at best. |

### A note on "MCP connections"

MCP servers are built for an **LLM agent** to call tools in conversation. A background poller that checks 30 tracking numbers every 30 minutes doesn't need an LLM in the loop. It should call the carrier REST APIs directly: it's cheaper, deterministic, and has one less moving part. MCP still earns a place in two spots:

- **Our backend exposes its own MCP server** (`list_deliveries`, `get_delivery`, `add_tracking`, `mark_delivered`). Then you can ask Claude "what's arriving this week?" or "add this tracking number for the drill bits" from Claude on any device. This is the modern feature that's actually new.
- **Email parsing uses an LLM** (Claude Haiku) to extract `{carrier, tracking#, item name, merchant, ETA}` from messy merchant emails. It falls back to regex when the parse is unambiguous.

We can borrow request/response shapes from UPS's official MCP repo without running it.

## 3. Architecture

```
 Gmail ──auto-forward──▶ track@<yourdomain>  (Cloudflare Email Routing)
                               │ Email Worker: POST raw MIME
                               ▼
┌──────────────── Backend (TrueNAS Docker app, behind cloudflared) ────────────────┐
│  API (FastAPI or Hono)                                                           │
│   ├─ /ingest/email   → parse (regex + Claude Haiku) → upsert shipment             │
│   ├─ /webhooks/fedex → push events                                               │
│   ├─ REST for apps   (list/add/edit/archive, auth = per-device token)            │
│   └─ /mcp            → MCP server (Streamable HTTP, OAuth or bearer)              │
│  Poller (scheduler)  → UPS / FedEx / USPS adapters, adaptive interval             │
│  Notifier            → APNs (token-based .p8) on status/ETA change               │
│  SQLite (Litestream backup) or Postgres                                          │
└──────────────────────────────────────────────────────────────────────────────────┘
                               │ REST + silent push to refresh
                ┌──────────────┴──────────────┐
           macOS app (SwiftUI)          iOS app (SwiftUI) + widget + Live Activity
```

**Key choices (recommendations):**

- **Hosting: your TrueNAS box.** You already run Docker apps there with `cloudflared` tunnels, so a public HTTPS endpoint for FedEx webhooks and the MCP server comes free, with no open ports. A tiny VPS or Fly.io is the alternative if you'd rather not depend on home uptime. The poller tolerates downtime fine; email ingest does not, which is why the email lands in a Cloudflare Worker first. The Worker can queue and retry if the box is down.
- **Sync: the backend is the source of truth, not CloudKit.** The server already has to know every package in order to poll it, so the apps are thin clients. That removes the iCloud sync complexity entirely. SwiftData can serve as an offline cache.
- **Apps: one SwiftUI multiplatform target** (macOS + iOS), mirroring the current two-pane layout. MapKit for the map, WidgetKit for a "next delivery" widget, ActivityKit for a Live Activity on out-for-delivery day.
- **Push:** APNs needs a **paid Apple Developer account ($99/yr)**. It's also required to install the iOS app beyond 7-day free-provisioning builds. Without it, a fallback is ntfy (self-hosted) or Pushover for notifications, plus a free-provisioned build re-signed weekly. That's annoying, so the paid account is recommended.
- **Email ingest: Cloudflare Email Routing + Email Worker** on a domain you control. That's free, and it mirrors Deliveries' forward-to-address flow exactly. The alternative is the Gmail API (watch a label) with no domain needed, but it involves OAuth and Pub/Sub plumbing.

## 4. Data model (first cut)

- `shipment`: id, title, carrier, tracking_number, merchant, order_number, status (`label_created | in_transit | out_for_delivery | delivered | exception | unknown`), eta_date, eta_window, eta_source (`carrier | email | manual`), last_event_at, last_location (lat/lon/text), archived_at, created_via (`email | app | mcp`), source_email_id, **direction** (`inbound | outbound`), **category** (see outgoing shipments), counterparty (recipient or sender name), linked_shipment_id (for example a return linked to its original order)
- `event`: shipment_id, timestamp, status_code, description, location, raw_json
- `email`: id, received_at, from, subject, raw (or R2 pointer), parse_result_json, parse_confidence
- `device`: id, platform, apns_token, auth_token
- `setting`: sort order, notification prefs, quiet hours

## 5. Feature list

**Parity (v1)**
- Forwarded-email ingest with item name pre-filled
- Manual add (paste a tracking number, auto-detect the carrier by pattern)
- List sorted by ETA/status/date added, with a "days until" badge and color by status
- Detail: events timeline, map, Mark Delivered, Edit, View Online (deep link to the carrier page)
- Push notifications on status change; Mac and iPhone stay in sync

**New (v1.x)**
- **UPS + FedEx actually auto-update** (the whole point)
- **MCP server** for Claude: "what's coming today?", "add this tracking number"
- **Out-for-delivery Live Activity** and a home-screen widget
- **Smarter email parsing:** multi-package orders split into separate items, and order-confirmation emails with no tracking number yet held as "awaiting shipment", then matched up later when the shipping email arrives
- **Auto-archive** N days after delivery
- **Daily digest** push/email: "3 arriving today"

**Outgoing shipments (requested 2026-12-01)**
- **Collect:** the same email pipeline, recognizing *label-purchase and shipper* emails: Pirate Ship, USPS Click-N-Ship, UPS/FedEx "you created a shipment" receipts, eBay/Etsy/Mercari "your label" emails, Amazon/retailer **return-label** emails, and UPS/FedEx "shipment from you" notifications. Manual add gets an Inbound/Outbound toggle; MCP gets `add_tracking(direction=outbound)`.
- **Identify direction:** the parser decides from sender plus content (a label you bought, a return authorization, or you named as shipper means outbound). Low-confidence cases default to inbound and are flagged for a one-tap fix.
- **Categorize:** `return` · `sale` (marketplace order you shipped) · `gift` · `warranty/RMA` · `personal` · `other`. Claude Haiku assigns it at parse time from merchant, subject and body. The user can edit it.
- **Track:** the same carrier adapters and poller. Nothing changes for the carrier APIs. (Packages billed to your own UPS/FedEx account could also be found automatically by account-level tracking, but FedEx charges for that; skip it.)
- **Outbound-specific behavior:**
  - **Returns:** "Delivered to the merchant N days ago, refund received?" reminder, auto-closed by a refund email if one is seen.
  - **Sales:** "delivered to buyer" notification, plus a proof-of-delivery snapshot (timestamp and location) kept for disputes.
  - **Claim window:** alert if an outbound package is stuck or exception for more than X days.
- **UI:** an Inbound / Outbound segmented control (or filter) and a direction icon on each row. The days-until badge means "days until it arrives at the recipient".

## 6. Build phases

| Phase | Deliverable | Done when |
|---|---|---|
| **0. Accounts** | UPS developer app, FedEx Track project (production key), USPS developer app, domain + Cloudflare Email Routing, Apple Developer account | All three carriers return real data for one of your live tracking numbers via `curl` |
| **1. Carrier adapters** | One `CarrierAdapter` interface (`detect`, `track → normalized events`) plus a CLI to test each | Normalized output for UPS, FedEx and USPS fixtures; recorded responses in tests |
| **2. Backend core** | DB, REST API, poller with adaptive cadence (2h in transit → 20m out for delivery → stop on delivered), Docker image, TrueNAS app + tunnel | `docker compose up` on TrueNAS; packages poll on their own |
| **3. Email ingest** | Cloudflare Email Worker → `/ingest/email`; regex parsers for common senders (Amazon, Shopify, UPS/FedEx notifications) + Claude Haiku fallback | Forward 20 real past emails; ≥90% produce a correct item |
| **4. Apps** | SwiftUI multiplatform app with list/detail/add/edit, APNs registration, Amazon order tracking from a hidden in-app browser (§7) | Daily-driver on Mac + iPhone; Deliveries retired |
| **5. Extras** | MCP endpoint, widget, Live Activity, digest (FedEx webhooks ruled out 2026-12-01: paid "Advanced" tier for 9-digit enterprise accounts, enabled by FedEx; polling stays) | Ask Claude "what's arriving today" and get a right answer |

A quick test with **one CLI script that tracks one UPS and one FedEx number** settles the riskiest unknown (whether the carriers grant personal API access) before we build anything else.

## 7. Risks and open questions

- **Carrier access approval.** FedEx and UPS both need an account number and a stated use case. Personal tracking of your own inbound packages is allowed, but packages *shipped to* you by a merchant on *their* account should still track by number. Confirm in Phase 0.
- **ToS:** stay a single-user app, never distribute the API keys, never resell.
- **UPS developer app on hold (2026-12-01):** the "Inbound" app showed every subscription Approved, but also a "non-technical issue" banner, and it never appeared in My Apps. The resolve link leads to UPS Contact Us, which failed with error UPS: 0002. **Fallback:** UPS My Choice (free) emails status and ETA changes for every UPS package addressed to Dave. Forward those emails to track.linger.dev and parse them as an event source. That is worth building regardless of API access, as a second source of ETAs.
- **USPS tracking is restricted (found 2026-12-01):** on real numbers, `/tracking/v3r2` returns 403: "The requested MID is not authorized for access to /tracking. USPS implemented Tracking API Access Controls 4/1/2026." Tracking packages USPS didn't ship under your own Mailer ID needs an approved USPS agreement. To apply, submit an inquiry at emailus.usps.com/s/usps-APIs or call the API Access Control Helpdesk at 1-877-672-0007 (option 6, then 2). **Fallback:** USPS Informed Delivery (free) emails status updates for packages addressed to you. Forward them to track.linger.dev, the same pattern as UPS My Choice.

- **Amazon tracking: decided 2026-12-01, client-side only.** See *Amazon tracking from the apps* below.
- **Home-hosted uptime:** mitigated by the Worker queue and an idempotent poller.
- **Decisions (2026-12-01):**
  1. Backend: **TypeScript + Hono**. The same code runs on Cloudflare Workers (D1 database, Cron Triggers) or as a Node container on TrueNAS. Data access goes through a small repository layer so D1 and SQLite can be swapped.
  2. Apple: Dave will get a **paid Apple Developer account** before Phase 4. APNs is the plan. To verify: whether a Worker can call APNs directly (APNs requires HTTP/2), or whether pushes need a small relay on the NAS.
  3. Forwarding domain: **`track.linger.dev`**. As of 2026-12-01, linger.dev's DNS is on Namecheap (`dns1/dns2.registrar-servers.com`). It has no MX or TXT records, and the apex and `www` point to 23.94.99.234. Email Routing requires the zone on Cloudflare, and putting just a subdomain on Cloudflare is an Enterprise feature. So Phase 0 includes **moving linger.dev's nameservers to Cloudflare** (free plan), after checking that the imported records include every existing subdomain.
  4. **No import.** Dave will provide one real tracking number per carrier for Phase 0/1 testing.

- **Aggregator fallback (built 2026-12-01, needs a 17TRACK key):** for numbers no direct adapter can track (UPS while its app is on hold, USPS numbers blocked by the MID rule, DHL, OnTrac, LaserShip, international), fall back to an aggregator such as 17TRACK's official API, which covers thousands of carriers and pushes updates by webhook. It would be a single `aggregator` adapter in `src/carriers/`. The poller calls it only after the direct carrier returns 401/403/404, or when detection finds no carrier, so the free or cheap quota goes to the hard cases. Before building: check the quota, pricing and terms (registration-based plans, auto-detect accuracy, whether personal use is allowed), and that the data source is the API, not scraping the consumer site.

### Native apps (started 2026-12-01)

`apps/Inbound`: one SwiftUI project (XcodeGen, `project.yml`) that builds for both Mac and iPhone from the same code, with a native UI rather than a web view. Signed with Dave's paid Apple Developer team (639MP5DV3C, active 2026-12-02). iPhone and Mac builds go to TestFlight with `apps/Inbound/scripts/testflight.sh` (App Store Connect app "Inbound Package Tracker", internal group "Dave" with automatic distribution, no review); see `apps/Inbound/README.md`. Push (APNs) is unblocked and not built yet. Built so far: sign-in (Keychain), Packages with an In/Out filter, Archive with search and month groups, package detail (facts, items, tracking history), add with a live carrier check, edit, mark delivered, archive, delete, and a carrier "check now". Amazon checks run mostly while the app is open; more background work is a later question.

Settings:
- **Amazon (built 2026-12-01, not yet run against real pages):** Settings has Amazon sign-in (a visible browser sheet), Check now, and Sign out. A hidden browser reads queued orders on launch, on coming to the front and on the 5-minute timer, at most every 30 minutes, 8 pages per run, 4 seconds apart. Code: `apps/Inbound/Inbound/Amazon/` (page script and selectors in `AmazonWeb.swift`, text rules in `AmazonParse.swift` with unit tests). Developer mode logs each check and can share the last page read, for tuning the selectors against real pages.
- **Server keys (built 2026-12-01; decided: status only):** Settings shows which keys the server has (FedEx, UPS, USPS, Anthropic, 17TRACK) via `GET /api/status`, which returns yes/no only. The keys stay Worker secrets, set with `wrangler secret put`, and are never typed into the app. Settings also shows the forwarding address.
- **Developer mode (built 2026-12-01):** a Settings toggle that adds a Debug tab with failing lookups (`/api/status` `problems`) and the Emails list with each parse result. Regular users never need the Emails list.

### Amazon tracking from the apps

Amazon has no tracking API, and orders it delivers itself have no carrier number. Deliveries handles this by having you sign in to Amazon inside the app, then reading your order pages from the device. Junecloud says passwords you enter "are not sent to our servers." Inbound does the same.

**Rule:** the Worker and the web UI never hold Amazon cookies and never fetch amazon.com. Only the native apps do, on your own device and network.

- **Sign-in:** a sheet with a visible `WKWebView` on amazon.com. You type the password and any two-step code yourself and tick "Keep me signed in." The app never sees or stores the password. Cookies live in the app's own persistent `WKWebsiteDataStore` on the device, never in iCloud or the API.
- **What gets refreshed:** active (not archived, not delivered) Inbound packages that are Amazon orders with no carrier number. The list comes from the API.
- **When:** on launch and when the app comes to the front. On the Mac, also every 30–60 minutes while it's running. On iOS, a best-effort `BGAppRefreshTask` (iOS decides how often). No refresh when nothing qualifies.
- **How:** a hidden, offscreen `WKWebView` that shares the sign-in's data store loads each order's "Track package" page, one at a time, a few seconds apart, with a small cap per run. Injected JavaScript reads the status line ("Arriving Monday", "Out for delivery", "Delivered today"), the ETA and delivery window, the tracking events, the real item name, and the carrier and tracking number if Amazon handed the package to UPS, USPS or FedEx.
- **Upload:** `POST /api/shipments/:id/client-update` with the parsed fields only (see docs/client-api.md), never page HTML or cookies. The server merges it like an email update, with event source `amazon`. If the update carries a carrier number, the normal carrier poller takes over from there. A real item name replaces Amazon's category title ("Electrical Accessories") unless you've renamed the package.
- **Server side (built 2026-12-01):** Amazon emails' "Track package" links are saved, trimmed to `orderId` + `shipmentId` + `packageIndex`, as the package's `carrier_url`. The `shipmentId` also keeps two boxes from one order apart. The queue, client-update and session-state endpoints are documented in [docs/client-api.md](docs/client-api.md).
- **Signed out:** a redirect to `/ap/signin` stops the run, marks Amazon as "sign-in needed" (shown in the app and on the web dashboard), and asks you to sign in again. Expect this every few weeks, as with Deliveries.
- **Bot check or CAPTCHA:** stop and ask you to open the sign-in sheet. The app never tries to solve or get around one.
- **Page changes:** all selectors live in one extractor file, tested against saved sample pages. If a page can't be read, the package keeps its email data and shows "Couldn't read Amazon's page." It never guesses.
- **Volume and terms:** Amazon's Conditions of Use forbid automated access in general. This is personal use of your own account, at roughly the rate you'd check by hand, which is what Deliveries does. The realistic risk is Amazon asking you to sign in or pass a check more often, so keep request volume low.
- **Without the apps:** Amazon emails still supply status and ETA, as they do now.

**Order of work:** the Mac app can run on your own Mac without the $99 Apple Developer account ("Sign to Run Locally" in Xcode), so the Amazon scraper could be built and proven there first. iOS on a real phone without the paid account needs re-signing every 7 days, and APNs needs the paid account either way.

### Forwarding-domain notes

- Cloudflare Email Routing needs a domain whose DNS is on Cloudflare. It works on a **subdomain** (e.g. `track.example.com`), which leaves any existing mail on the main domain alone.
- Use an **unguessable address** (e.g. `pkg-7f3k9q@track.example.com`). The Worker also checks that mail arrived via Gmail forwarding (ARC/DKIM from gmail.com), so strangers can't inject packages. Everything else gets dropped.
- Gmail sends a **verification email** to a new forwarding address. The Worker recognizes it and surfaces the code or link, through a log line or a push notification.
- Gmail filter: forward only messages that match shipping keywords or senders, rather than everything.
- Fallback with no domain: the Gmail API watching a label. That means more OAuth plumbing, so it isn't preferred.

## Sources

- [Junecloud status page](https://junecloud.com/support/status.html) · [MacRumors, Apr 2022](https://www.macrumors.com/2022/04/08/deliveries-app-losing-functionality/) · [9to5Mac](https://9to5mac.com/2022/04/08/package-tracking-app-deliveries-warns-of-shaky-future-as-shipping-companies-break-compatibility)
- [FedEx Track API docs](https://developer.fedex.com/api/en-ae/catalog/track/docs.html) · [FedEx quotas & rate limits](https://developer.fedex.com/api/en-pw/guides/ratelimits.html)
- [UPS official MCP server listing](https://mcpservers.org/servers/UPS-API/ups-mcp) · [UPS Developer Resource Center](https://www.ups.com/es/en/business-solutions/expand-your-online-business/upgrade-digital-technology/developer-resource-center)
- [USPS Web Tools retired Jan 25, 2026](https://www.usps.com/business/web-tools-apis/welcome.htm) · [USPS developer portal](https://developers.usps.com/apis?page=1)
- [Ship24 pricing](https://www.ship24.com/pricing) · [Parcels App API pricing](https://parcelsapp.com/developers/pricing)
