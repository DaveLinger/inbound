<div align="center">

# 📦 Inbound

**Forward the email. Inbound tracks the package.**

A self-hosted package tracker, built to replace Junecloud's Deliveries.
Forward a shipping email (or let a Gmail filter do it) and Inbound pulls out the item, the carrier and
the tracking number, polls the carrier until it's delivered, and shows everything coming to you, and
everything you've sent, in one color-coded list.

![TypeScript](https://img.shields.io/badge/typescript-5-3178C6?logo=typescript&logoColor=white)
![Cloudflare Workers](https://img.shields.io/badge/runs%20on-Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white)
![Cost](https://img.shields.io/badge/hosting-%240%20free%20tier-success)
![Tests](https://img.shields.io/badge/tests-51-brightgreen)
![Status](https://img.shields.io/badge/status-live%20(FedEx%20%2B%20email)-yellow)

[Design principles](#design-principles) · [How it works](#how-it-works) · [What it understands](#what-it-understands) ·
[The app](#the-app) · [Quick start](#quick-start) · [Testing](#testing) · [Status](#status) ·
[**Build plan →**](PLAN.md)

<br>

<img src="docs/screenshots/web.png" alt="Inbound on the web: the package list colored by carrier, a week of arrivals, and recent tracking activity" width="100%">

<img src="docs/screenshots/mac.png" alt="Inbound on the Mac: sections, the package list, and a package's details and tracking history" width="100%">

<img src="docs/screenshots/iphone-list.png" alt="Inbound on iPhone: the package list" width="32%">
&nbsp;
<img src="docs/screenshots/iphone-detail.png" alt="Inbound on iPhone: a package's details and tracking history" width="32%">

</div>

---

## Design principles

### 1. The cheapest path that works

Every email climbs a ladder and stops at the first rung that can handle it:

| Rung | What runs | Cost | Used for |
| --- | --- | --- | --- |
| **1. Code only** | Pattern rules in [`parse.ts`](src/ingest/parse.ts) | **$0**, instant | Tracking numbers (check digits verified), carriers, status words, carrier notices, Pirate Ship receipts and notices, gifts shipping to someone else, Gmail's forwarding confirmation |
| **2. Claude Haiku** | One small call per email ([`llm.ts`](src/ingest/llm.ts)) | Well under a cent | What rules can't read reliably: the item name, the store, return vs. sale vs. gift, order numbers, "arrives Thursday" |
| **3. Carrier APIs** | UPS, FedEx and USPS directly | **$0** | Live status, events, ETA and delivery window |
| **4. 17TRACK** | Fallback aggregator, free credits only | 1 of 200 free credits per new number | Numbers a carrier won't serve yet. Never used for history, never on a paid plan |

Claude never invents a tracking number: one it reports is kept only if it appears in the email and
passes the carrier's check digit. Without an Anthropic key, Inbound runs on rules alone.

### 2. Polls like it's paying for it

Polling adapts to the package: every 6 hours with only a label, 3 hours in transit, hourly the day it's
due, every 20 minutes out for delivery, and never again once delivered. History is free: imported and
archived packages are **never polled**; each is looked up once, when you first open it, through the free
carrier APIs only.

### 3. Built for both directions

Outgoing packages are first-class: return labels, things you sold, gifts shipped straight to someone
else, Pirate Ship labels. They get their own color, a mirrored layout, and an **outgoing** tag, and
their ETA means "arrives at the recipient".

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

**Shipping emails**

| Email | What happens |
| --- | --- |
| *"Your order has shipped"* from a store, with a tracking link | 📦 New package, named for the item ("Magna-Tiles Combo 62 Piece Set", not "Your order") |
| UPS / FedEx / USPS notices, Informed Delivery | 🔄 Updates the package it's about, or creates it |
| Amazon *"Shipped 1 item"* (no tracking number) | 🧾 Held by order number until a later email supplies one |
| An order shipping to *Rhoda - PORTLAND, OR* | 🎁 Outgoing gift, recipient Rhoda (anyone who isn't `OWNER_NAME`) |
| A return label | ↩️ Outgoing, category **return** |
| Pirate Ship receipt *"Label Rhoda: 1 Label Batch"* | 🏷️ Outgoing "Label to Rhoda", waiting for its number |
| Pirate Ship tracking email BCC'd to you | 🔗 Attaches the number to that label |
| Pirate Ship *"Your shipment is on its way"* from a seller | 📦 Incoming, from that seller |
| Gmail's forwarding confirmation | 🔑 The code and confirm link show in the **Emails** tab |
| Newsletters, receipts for services, prices that look like numbers | 🚫 Ignored |

**Your Deliveries history**

| In the export | What happens |
| --- | --- |
| Archived packages (most of them) | 🗃️ Into the **Archive** tab, never polled, looked up once when opened |
| Delivered (checkmark icon, *"Delivered, In/At Mailbox: FAIRMONT, WV"*) | ✅ Delivered, with the time and place |
| Amazon order entries | 🧾 Order number and real item name, stored as history |
| The same number added twice | 🔀 Merged: your typed name wins over the email subject |
| Stray emails with no number | 🚫 Left out |
| A reused number the carrier now uses for someone else's package | 🛡️ Your history is kept, not overwritten |

---

## The app

There's a web app, and native Mac and iPhone apps built from one SwiftUI project ([apps/Inbound](apps/Inbound/README.md)). All three look and behave the same:

| | |
| --- | --- |
| 🎨 **Color says carrier** | UPS brown, FedEx purple, USPS blue; everything **outgoing is green** and right-aligned, like a sent message |
| 📈 **Rows fill as packages travel** | Elapsed time from the first scan (or when the package reached Inbound) to the ETA. In transit tops out at 85%; due today, out for delivery or late is 90%. Only delivered is 100%. No ETA, no fill |
| 🗓️ **Human dates** | "Arriving Monday · 11:20 AM – 3:20 PM", "checked 24 min ago" (exact time on hover), events grouped by day with only the newest at full strength |
| ✅ **Mark delivered archives** | Hand-marked packages go straight to the Archive; carrier-delivered ones follow after three days |
| ✏️ **Edit in place** | Name, direction, category, store or recipient, ETA, carrier and tracking number; Esc cancels, Delete asks twice |
| 🔗 **View on the carrier** | Always there, even before Inbound can track that carrier |

---

## Quick start

> **Requires** Node 24+ and a free Cloudflare account. Email forwarding also needs a domain whose DNS
> is on Cloudflare.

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

Then point Gmail at it: **Settings → Forwarding** → add your Inbound address, and create a filter
(**Has the words**) that forwards matching mail to it. This is the one Dave uses:

```text
{from:ups.com from:fedex.com from:usps.com from:shipment-tracking@amazon.com from:auto-confirm@amazon.com from:order-update@amazon.com from:shipping.amazon.com from:pirateship.com subject:"has shipped" subject:"on its way" subject:"just shipped" subject:"on the way" subject:"shipment from order" subject:"tracking number" subject:"out for delivery" subject:"has been delivered" subject:"return label" subject:"shipping confirmation" subject:"shipment notification"}
```

Button installs update themselves daily; from a clone, `git pull && npm run deploy`. The apps say
in Settings when your server is behind. The full walkthrough (Email Routing, the Gmail
filter, keys, a custom domain, archiving, importing from Deliveries, updating) is in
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

## Testing

```sh
npm test          # node:test, no network
npm run typecheck
```

The parser tests are regression cases from real mail: prices that look like tracking numbers,
progress bars that say "Delivered" before anything was, future tense ("once delivered"), gifts,
numbers that only appear in the HTML part, Pirate Ship receipts, notices and BCC copies. The import
tests come from a real 1,609-package Deliveries export, and the 17TRACK tests run against a fake
`fetch`.

---

## Status

| Piece | State |
| --- | --- |
| Worker, D1, cron, web app at `inbound.linger.dev` | ✅ Live |
| Email intake: Gmail filter → Email Routing → parser | ✅ Live; ~19 of 20 real emails parsed right |
| FedEx tracking | ✅ Live: events, ETA and delivery window |
| USPS tracking | ⏳ Keys work, but USPS's 2026 access controls return 403; access request submitted. 17TRACK wants a paid plan for USPS, so not used |
| UPS tracking | ✅ Through 17TRACK (UPS's own developer app is still held by UPS) |
| 17TRACK fallback | ✅ Live on free credits (195 of 200 left); reads cost nothing |
| Pirate Ship labels (receipt + BCC'd tracking email) | 🧪 Built and tested locally; waiting on a real label |
| Deliveries import | ✅ Done: 1,524 packages imported from the real export |
| Auto-archive, Mark delivered → Archive | ✅ Live |
| Progress fill, redesigned detail panel, in-place editing | ✅ Live |
| Native Mac + iPhone apps | ✅ Built (`apps/Inbound`); iPhone and Mac builds ship through TestFlight (`apps/Inbound/scripts/testflight.sh`) |
| Amazon order checks in the apps | 🧪 Built; waiting on a real signed-in Amazon order page to tune the reader |
| Push notifications | ✅ Live through the relay (`relay/`): out for delivery, delivered, problems, date changes and more, chosen per device, combined when several change at once, with quiet hours |
| MCP server ("what's arriving today?"), stats from the imported history | 🔜 Next up |

The **[build plan](PLAN.md)** has the research, the reasoning behind each decision, and the roadmap.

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
│   │   ├── api.ts         # REST API (Hono), basic auth
│   │   ├── email.ts       # intake: sender check, parse, create or update
│   │   ├── poll.ts        # carrier first, 17TRACK fallback, one-time lookups
│   │   ├── cadence.ts     # how often to poll, by status and ETA
│   │   ├── db.ts          # D1 queries
│   │   ├── notify.ts · notify-core.ts  # what changed → push notifications via the relay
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
