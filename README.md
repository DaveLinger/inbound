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
[![Tests](https://github.com/DaveLinger/inbound/actions/workflows/test.yml/badge.svg)](https://github.com/DaveLinger/inbound/actions/workflows/test.yml)

[Design principles](#design-principles) · [How it works](#how-it-works) · [Example emails](#example-emails) ·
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

### 1. Reading emails: cheapest

Every email gets the free path first and only pays when it has to:

| Step | What runs | Cost | Used for |
| --- | --- | --- | --- |
| **1. Code only** | Pattern rules in [`parse.ts`](src/ingest/parse.ts) | **$0**, instant | Tracking numbers (check digits verified), carriers, status words, carrier notices, Pirate Ship receipts and notices, gifts shipping to someone else |
| **2. Claude Haiku** | One small call per email ([`llm.ts`](src/ingest/llm.ts)) | Well under a cent | Emails the rules can't finish on their own: the item name, the store, return vs. sale vs. gift, order numbers, "arrives Thursday" |

Claude never invents a tracking number: one it reports is kept only if it appears in the email and
passes the carrier's check digit. Without an Anthropic key, Inbound runs on rules alone.

### 2. Tracking data: best

Each package is tracked by the best source that will answer for it:

| Step | Where it runs | Why it's in this order |
| --- | --- | --- |
| **1. Carrier APIs** (UPS, FedEx, USPS) | The server | The best data: fast, clean, free, and it refreshes on its own around the clock |
| **2. 17TRACK** | The server | An aggregator for numbers a carrier's API won't serve. Free credits only, never history |
| **3. The carrier's tracking page** | Your iPhone or Mac | Last resort, and a check on 17TRACK when it has no expected date or no new scan in 6 hours. The page has to be read from your own device to get past bot detection. A Mac reads whenever the app is running; an iPhone reads while open, and the server wakes it with a silent push when something is due (Amazon order pages too, once you sign in to Amazon in the app) |

Carrier emails fill the gaps between lookups: USPS Informed Delivery, UPS My Choice and FedEx
Delivery Manager are free, and their "out for delivery" and "delivered" emails update packages on
their own. Inbound says on each package how it's being tracked, and notifies you if tracking stops
(a key turned down, 17TRACK out of credits, or packages no device has checked in 12 hours).

The server polls on a schedule that fits the package: every 6 hours with only a label, every 3 in
transit, hourly the day it's due, every 20 minutes out for delivery, and never once delivered.

---

## How it works

One package, from the shipper to the Archive:

```mermaid
flowchart TD
    A["🏬 The shipper sends your order"] --> B["✉️ A shipping email lands in Gmail"]
    B --> C["📨 Your Gmail filter or the Gmail script<br/><small>sends it to Inbound</small>"]
    C --> D["🔍 Inbound reads the email<br/><small>rules first, Claude Haiku for the rest</small>"]
    D --> E["📱 The package shows up in the apps<br/><small>item, store, carrier, tracking number</small>"]
    E --> F["🚚 1. The carrier's API<br/><small>UPS · FedEx · USPS, from the server</small>"]
    F -- "carrier won't answer" --> G["🛰️ 2. 17TRACK<br/><small>free credits, from the server</small>"]
    G -- "17TRACK can't either" --> H["📲 3. Your iPhone or Mac<br/><small>reads the carrier's tracking page</small>"]
    F & G & H --> I["🔔 Updates and notifications<br/><small>a new date, out for delivery, a problem</small>"]
    M["📧 Carrier emails<br/><small>out for delivery, delivered</small>"] -.-> I
    I --> J["✅ Delivered"]
    J --> K["🗃️ Moves to the Archive<br/><small>a day after delivery</small>"]
```

1. **The shipper ships** and emails you a confirmation with the tracking number (or, from Amazon, just
   an order number).
2. **Gmail sends it to Inbound**, through a forwarding filter or the Gmail script.
3. **Inbound reads it**: pattern rules find the carrier and tracking number, and Claude Haiku fills in
   what rules can't, like the item's name. An email about a package Inbound already knows updates
   it instead of making a new one.
4. **The package appears** on the web, iPhone and Mac, colored by carrier and sorted by when it's due.
5. **Inbound tracks it** with the best source that answers: the carrier's own API, then 17TRACK, then
   your iPhone or Mac reading the carrier's page. Carrier emails fill the gaps. Every change (a new
   date, out for delivery, a problem) can send a notification through the [push relay](relay/README.md).
6. **It's delivered**, and a day later it moves to the Archive on its own, history and all.

---

## Example emails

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

> **Requires** a free Cloudflare account and a free GitHub account.

### 1. Deploy the server

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/DaveLinger/inbound)

Cloudflare copies the repo to your GitHub, creates the Worker and its database, asks for a password,
and keeps it up to date: a GitHub Action in your copy brings in new versions daily and Cloudflare
redeploys them.

Sign in to the web page or the apps with the Worker's address and that password, then fill in
**Settings**: the carrier keys you have (FedEx, UPS, USPS, a free 17TRACK key for backup tracking,
Anthropic for reading emails) and your name. Each key is tried as you save it. Notifications go
through the shared push relay, so they work with no Apple account of your own.

<details>
<summary>Deploying from your own computer instead</summary>

For running it from a clone you manage yourself, without a copy on GitHub. It still runs on your
Cloudflare account. Needs Node 24+.

```sh
git clone https://github.com/DaveLinger/inbound.git && cd inbound
npm install
npx wrangler login
npm run deploy                           # creates the Worker and its database, prints its URL
npx wrangler secret put APP_PASSWORD     # the password the apps and web page ask for
```

The database sets itself up on the first request. To update, `git pull && npm run deploy`.

</details>

### 2. Send it your shipping emails

**A Gmail filter** is the simplest way. It forwards shipping mail to an address on Cloudflare Email
Routing, which needs a domain of your own on Cloudflare. Set up the address (steps in
[docs/deploy.md](docs/deploy.md#gmail-forwarding-needs-a-domain-on-cloudflare)), enter it in
**Settings → Shipping emails**, then in Gmail create a filter with this search that forwards to it:

```text
{from:ups.com from:fedex.com from:usps.com from:shipment-tracking@amazon.com from:auto-confirm@amazon.com from:order-update@amazon.com from:shipping.amazon.com from:pirateship.com subject:"has shipped" subject:"has been shipped" subject:"on its way" subject:"just shipped" subject:"on the way" subject:"shipment from order" subject:"tracking number" subject:"out for delivery" subject:"has been delivered" subject:"return label" subject:"shipping confirmation" subject:"shipment notification"}
```

**No domain? Use the Gmail script.** In the web app, **Settings → Shipping emails → Gmail script**
gives you a short script to paste into Google Apps Script, already filled in for your server. It
checks Gmail every 5 minutes with the same search and sends new matches to Inbound.

### 3. Recommended: the carriers' delivery emails

Sign up for USPS Informed Delivery, UPS My Choice and FedEx Delivery Manager (all free) with your
home address. Inbound reads their emails, so packages keep updating even for carriers it can't
track live.

### 4. Optional: share it with friends and family

One server can track packages for a few other people. Everyone's packages, keys and settings are
kept apart, and all of it is stored in the database on your server.

- **Settings → People → Add someone** gives them a forwarding address on your domain (their first
  name plus a random part). Turn on a catch-all on Email Routing so new addresses work without a
  rule each ([docs/deploy.md](docs/deploy.md#sharing-your-server)).
- **Invite** makes a link to send them. They open it on an iPhone or Mac with the Inbound app and
  sign in with Apple. **Make a password** is the alternative for anyone without an Apple Account.
- They set up their own Gmail filter to their address. Your carrier keys work for them too, with
  a switch per key under **Settings → Share with people**.
- **Remove** signs them out at once and deletes their packages after 30 days, unless you restore
  them first.

The apps say in Settings when your server is behind. The full walkthrough (email intake, keys, a
custom domain, archiving, importing from Deliveries, updating, local development) is in
**[docs/deploy.md](docs/deploy.md)**.

## License

Copyright (C) 2026 Dave Linger. Inbound is free software under the [GNU Affero General Public License v3.0](LICENSE): you can use, change and share it, and if you run a changed version for other people, you must offer them its source code.
