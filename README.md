<div align="center">

# 📦 Inbound

**Forward the email. Inbound tracks the package.**

A self-hosted package tracker, built to replace Junecloud's Deliveries.
Forward a shipping email (or let a Gmail filter do it) and Inbound pulls out the item, the carrier and
the tracking number, polls the carrier until it's delivered, and shows everything coming to you, and
everything you've sent, in one color-coded list. Coming from Deliveries? Inbound imports your
Deliveries export, history and all.

![TypeScript](https://img.shields.io/badge/typescript-5-3178C6?logo=typescript&logoColor=white)
![Cloudflare Workers](https://img.shields.io/badge/runs%20on-Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white)
![Cost](https://img.shields.io/badge/hosting-%240%20free%20tier-success)
![Tests](https://img.shields.io/badge/tests-86-brightgreen)

[Design principles](#design-principles) · [How it works](#how-it-works) · [What it understands](#what-it-understands) ·
[Quick start](#quick-start) · [**Build plan →**](PLAN.md)

<br>

<img src="docs/screenshots/web.png" alt="Inbound on the web: the package list colored by carrier, a week of arrivals, and recent tracking activity" width="100%">

<img src="docs/screenshots/mac.png" alt="Inbound on the Mac: sections, the package list, and a package's details and tracking history" width="100%">

<img src="docs/screenshots/iphone-list.png" alt="Inbound on iPhone: the package list" width="32%">
&nbsp;
<img src="docs/screenshots/iphone-detail.png" alt="Inbound on iPhone: a package's details and tracking history" width="32%">

</div>

---

## Design principles

### 1. Cheapest: reading emails

Every email gets the free path first and only pays when it has to:

| Step | What runs | Cost | Used for |
| --- | --- | --- | --- |
| **1. Code only** | Pattern rules in [`parse.ts`](src/ingest/parse.ts) | **$0**, instant | Tracking numbers (check digits verified), carriers, status words, carrier notices, Pirate Ship receipts and notices, gifts shipping to someone else |
| **2. Claude Haiku** | One small call per email ([`llm.ts`](src/ingest/llm.ts)) | Well under a cent | Emails the rules can't finish on their own: the item name, the store, return vs. sale vs. gift, order numbers, "arrives Thursday" |

Claude never invents a tracking number: one it reports is kept only if it appears in the email and
passes the carrier's check digit. Without an Anthropic key, Inbound runs on rules alone.

### 2. Best: tracking data

Each package is tracked by the best source that will answer for it:

| Step | Where it runs | Why it's in this order |
| --- | --- | --- |
| **1. Carrier APIs** (UPS, FedEx, USPS) | The server | The best data: fast, clean, free, and it refreshes on its own around the clock |
| **2. 17TRACK** | The server | An aggregator for numbers a carrier's API won't serve. Free credits only, never history |
| **3. The carrier's tracking page** | Your iPhone or Mac | Last resort, and a check on 17TRACK when it has no expected date or no new scan in 6 hours. The page has to be read from your own device to get past bot detection. A Mac reads whenever the app is running; an iPhone reads while open, and the server wakes it with a silent push when something is due |

Carrier emails fill the gaps between lookups: USPS Informed Delivery, UPS My Choice and FedEx
Delivery Manager are free, and their "out for delivery" and "delivered" emails update packages on
their own. Inbound says on each package how it's being tracked, and notifies you if tracking stops
(a key turned down, 17TRACK out of credits, or packages no device has checked in 12 hours).

The server polls on a schedule that fits the package: every 6 hours with only a label, every 3 in
transit, hourly the day it's due, every 20 minutes out for delivery, and never once delivered.

---

## How it works

```mermaid
flowchart LR
    G["📧 Gmail<br/><small>filter forwards shipping mail</small>"] --> E["✉️ Cloudflare Email Routing<br/><small>pkg-…@track.your.domain</small>"]
    E --> W["⚙️ Inbound Worker<br/><small>email · API · web UI · cron</small>"]
    W --> R{"Parse<br/><small>rules first</small>"}
    R -- "item, store, direction" --> H["🤖 Claude Haiku<br/><small>optional · cents</small>"]
    R --> DB[("🗄️ D1<br/><small>shipments · events · emails</small>")]
    H --> DB
    C["⏱️ Cron · every 15 min"] --> P{"Poll what's due"}
    P --> UPS["🟫 UPS"]
    P --> FX["🟪 FedEx"]
    P --> US["🟦 USPS"]
    P -. "carrier refuses" .-> T["🛰️ 17TRACK<br/><small>free credits</small>"]
    UPS & FX & US & T --> DB
    C --> A["🗃️ Auto-archive<br/><small>3 days after delivery</small>"]
    DB --> UI["🖥️ Web app<br/><small>inbound.linger.dev</small>"]
    DB -- "what changed" --> N["📡 Push relay<br/><small>push.linger.dev</small>"]
    N --> APP["📱 iPhone + Mac apps"]
    D["📥 Deliveries export"] --> UI
```

1. **A Gmail filter** forwards shipping mail to a private address on Cloudflare Email Routing.
2. **The Worker** checks it came from your forwarder, stores it, and parses it: rules first, Claude
   Haiku for the parts rules can't read.
3. **New packages** are created; emails about known numbers or orders update them instead. A Pirate
   Ship receipt (no number yet) is joined up with the tracking email that follows.
4. **The cron** polls whatever is due, archives what was delivered more than three days ago, and the
   web app shows the result.
5. **Anything that changed** (out for delivery, delivered, a problem, a new date) goes to the apps as a
   push notification through the [relay](relay/README.md), filtered by each device's choices.

---

## What it understands

| Email | What happens |
| --- | --- |
| *"Your order has shipped"* from a store, with a tracking link | 📦 New package, named for the item ("Magna-Tiles Combo 62 Piece Set", not "Your order") |
| UPS / FedEx / USPS notices, Informed Delivery | 🔄 Updates the package it's about, or creates it |
| Amazon *"Shipped 1 item"* (no tracking number) | 🧾 Held by order number until a later email or the app's read of Amazon supplies one; if the carrier's email got there first, the two become one package |
| An order shipping to *Rhoda - PORTLAND, OR* | 🎁 Outgoing gift, recipient Rhoda (anyone who isn't `OWNER_NAME`) |
| A return label | ↩️ Outgoing, category **return** |
| Pirate Ship receipt *"Label Rhoda: 1 Label Batch"* | 🏷️ Outgoing "Label to Rhoda", waiting for its number |
| Pirate Ship tracking email BCC'd to you | 🔗 Attaches the number to that label |
| Pirate Ship *"Your shipment is on its way"* from a seller | 📦 Incoming, from that seller |
| Gmail's forwarding confirmation | 🔑 The code and confirm link show in **Settings → Recent emails** |
| Newsletters, receipts for services, prices that look like numbers | 🚫 Ignored |

---

## Quick start

> **Requires** Node 24+ and a free Cloudflare account. No domain needed: a short script in your
> Gmail sends shipping emails to the server.

```sh
git clone https://github.com/DaveLinger/inbound.git && cd inbound
npm install
npx wrangler login
npm run deploy                           # creates the Worker and its database, prints its URL
npx wrangler secret put APP_PASSWORD     # the password the apps and web page ask for
```

That's the whole server. The database sets itself up on the first request. Sign in to the app with
the Worker's URL and that password, then fill in **Settings**: the carrier keys you have (FedEx,
UPS, USPS, a free 17TRACK key for backup tracking, Anthropic for reading emails), your forwarding
address and your name. Each key is tried as you save it. Notifications go through the shared push
relay, so they work with no Apple account of your own.

Or deploy in one click. Cloudflare copies the repo to your GitHub, creates the database, asks for
the password, and keeps it up to date: a GitHub Action in your copy brings in new versions daily
and Cloudflare redeploys them.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/DaveLinger/inbound)

Then connect Gmail: in the web app, **Settings → Shipping emails → Gmail script** gives you a script
to paste into Google Apps Script, already filled in for your server. It checks every 5 minutes for
mail matching this search (if you have a domain on Cloudflare, you can forward mail with this filter
instead):

```text
{from:ups.com from:fedex.com from:usps.com from:shipment-tracking@amazon.com from:auto-confirm@amazon.com from:order-update@amazon.com from:shipping.amazon.com from:pirateship.com subject:"has shipped" subject:"has been shipped" subject:"on its way" subject:"just shipped" subject:"on the way" subject:"shipment from order" subject:"tracking number" subject:"out for delivery" subject:"has been delivered" subject:"return label" subject:"shipping confirmation" subject:"shipment notification"}
```

**Recommended:** sign up for the carriers' free delivery emails (USPS Informed Delivery, UPS My
Choice, FedEx Delivery Manager) with your home address. Inbound reads them, so packages keep
updating even for carriers it can't track live.

Button installs update themselves daily; from a clone, `git pull && npm run deploy`. The apps say
in Settings when your server is behind. The full walkthrough (the Gmail script, Email Routing,
keys, a custom domain, archiving, importing from Deliveries, updating) is in
**[docs/deploy.md](docs/deploy.md)**.

**Try things without deploying:**

```sh
npm run track -- 327439719584                 # one number through the carrier adapters
npm run parse -- message.eml                  # an email through the parser (rules + Claude)
node src/cli/peek-email.ts message.eml "1Z"   # the text the parser actually sees
npm run dev                                   # local Worker on :8787 with a local D1
```

Or replay a saved email against the live Worker without saving anything:

```sh
curl -u x:$APP_PASSWORD --data-binary @message.eml "https://<your-worker>/api/ingest?dry_run=1"
```

---

## Project layout

```text
inbound/
├── src/
│   ├── carriers/          # one adapter per carrier, plus detection
│   │   ├── ups.ts · fedex.ts · usps.ts   # OAuth + track → normalized events
│   │   ├── seventeentrack.ts             # free-credit fallback aggregator
│   │   ├── detect.ts · checksum.ts       # number patterns and check digits
│   │   └── types.ts                      # TrackingResult, ShipmentStatus
│   ├── ingest/
│   │   ├── parse.ts       # rules: numbers, carriers, status, gifts, Pirate Ship
│   │   ├── llm.ts         # Claude Haiku extraction + merge (rules win on facts)
│   │   └── deliveries-import.ts  # Junecloud Deliveries export → rows
│   ├── worker/
│   │   ├── index.ts       # fetch · email · scheduled entry points
│   │   ├── api.ts         # REST API (Hono): basic auth for the apps, a cookie for the web page
│   │   ├── auth.ts        # the web sign-in page and its session cookie
│   │   ├── email.ts       # intake: sender check, parse, create or update
│   │   ├── gmail-script.ts  # the Gmail Apps Script that sends shipping mail in (no domain needed)
│   │   ├── poll.ts        # carrier first, 17TRACK fallback, one-time lookups
│   │   ├── cadence.ts     # how often to poll, by status and ETA
│   │   ├── db.ts          # D1 queries
│   │   ├── notify.ts · notify-core.ts  # what changed → push notifications via the relay
│   │   ├── wake.ts        # silent push: wakes the iPhone to read carrier pages that are due
│   │   ├── tracking-note.ts  # "Updated by FedEx · 2 hr ago", and a warning when tracking stalls
│   │   └── ui.ts          # the web app (one page, no build step)
│   └── cli/               # track · parse-email · peek-email
├── relay/                 # push relay Worker (push.linger.dev): holds the APNs key
├── apps/Inbound/          # native Mac + iPhone app (SwiftUI)
├── migrations/            # D1 schema
├── test/                  # node:test suites
├── docs/                  # deploy guide, carrier API setup
├── PLAN.md                # research notes and build plan
├── wrangler.jsonc         # your own server: Worker, D1 binding, cron
└── wrangler.linger.jsonc  # Dave's server (npm run deploy picks it on his account)
```

## License

Copyright (C) 2026 Dave Linger. Inbound is free software under the [GNU Affero General Public License v3.0](LICENSE): you can use, change and share it, and if you run a changed version for other people, you must offer them its source code.
