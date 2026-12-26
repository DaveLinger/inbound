# Deploying Inbound to Cloudflare

Everything runs on Cloudflare's free tier: one Worker (web UI, API, poller every 15 min, email intake) and a D1 database.

## One-time setup

The `npx wrangler` commands use the version pinned in this project, so a global install isn't required.

1. **Sign in** (opens a browser):
   ```bash
   npx wrangler login
   ```
2. **Deploy.** The first deploy creates the Worker and its D1 database, and prints the address,
   `https://inbound.<your-subdomain>.workers.dev`:
   ```bash
   npm run deploy
   ```
   The Worker creates its tables on the first request and applies new migrations after later
   deploys, so there's no separate database step. If deploy says *"You need a workers.dev
   subdomain"*, open **Workers & Pages** in the Cloudflare dashboard once (that creates one), then
   deploy again.
3. **Set the password** (it prompts, so nothing lands in shell history):
   ```bash
   npx wrangler secret put APP_PASSWORD
   ```
4. **Sign in to the app** with the Worker's address and that password (the web page at the same
   address takes any username with it). Then, in **Settings**:
   - **Server keys:** tap one to enter it. Inbound tries each key as you save it and refuses ones
     the service rejects. Keys are stored encrypted in the database, with a key derived from
     `APP_PASSWORD`, so changing the password means entering them again.
     - **FedEx, UPS, USPS:** free developer accounts; see [phase0-carrier-setup.md](phase0-carrier-setup.md).
     - **17TRACK:** backup tracking for numbers a carrier API won't serve (UPS without keys, USPS's
       403 access controls). Create an account at [api.17track.net](https://api.17track.net) and
       copy the security key. New accounts get 200 credits, once; each number handed to 17TRACK
       spends one, and only undelivered packages under 30 days old that the carrier refused are sent.
       The balance is at `/api/17track/quota`.
     - **Anthropic** (optional): reads the shipping emails the built-in rules can't.
   - **Shipping emails:** the address mail arrives at, the Gmail address that forwards to it, and
     your name (spots gifts shipping to someone else). See *Email intake* below.

**Secrets still work.** Anything set with `npx wrangler secret put` (`FEDEX_CLIENT_ID`,
`SEVENTEEN_TRACK_KEY`, `INGEST_ADDRESS`, …; the full list is in `wrangler.jsonc`) wins over the app,
and the app shows it as set on the server without letting it be changed there.

**Moving secrets into the app.** Cloudflare won't show a secret once it's set, but the Worker can
read it. Deploy once with `npm run deploy -- --var IMPORT_SECRETS:1` and open the server's `/health`.
Every key and setup value set as a secret gets copied into the settings table, encrypted. Then
delete those secrets with `npx wrangler secret delete NAME`, keeping `APP_PASSWORD`, and run
`npm run deploy` again without the flag. From then on the keys are managed in the app.

**Your own domain:** add `"routes": [{ "pattern": "inbound.example.com", "custom_domain": true }]` to
`wrangler.jsonc` and deploy again.

**Dave's server** (inbound.linger.dev) lives in `wrangler.linger.jsonc`. `npm run deploy` uses it
when wrangler is signed in to his account and the generic `wrangler.jsonc` otherwise, so a stray
deploy can't replace the live server with an empty one.

## Updating your server

Updating brings in the fixes; your packages, keys and settings stay as they are, and any database changes apply themselves on the first request after the deploy. When your server is behind, the apps say **Server update available** in Settings.

- **Deployed with the button:** nothing to do. Your copy of the repo has a GitHub Action, **Update from Inbound**, that brings in the latest code that passed its tests, once a day; Cloudflare then redeploys. To update right away, open your repo's **Actions** tab → **Update from Inbound** → **Run workflow**. To turn updates off, use **Disable workflow** on the same page.

  The Action replaces every file except your `wrangler.jsonc` and the files in `.github/workflows`, so changes you've made to other files are overwritten. If a new version ever needs a change in `wrangler.jsonc` (a new setting or schedule), you add that yourself; this guide will say what.

  Copies made before the sign-in limit (server version 3) can add this line above `"vars"` in `wrangler.jsonc`. It's optional: without it, wrong passwords are still limited, but counted separately by each instance of the Worker.

  ```jsonc
  "ratelimits": [{ "name": "LOGIN_LIMIT", "namespace_id": "1002", "simple": { "limit": 10, "period": 60 } }],
  ```

  Copies made before the `stable` branch keep updating from `main`. To get only versions that passed their tests, change `main` to `stable` on the `git fetch` line of `.github/workflows/update.yml`.
- **Deployed from a clone:**

  ```sh
  git pull
  npm install
  npm run deploy
  ```

If the notice says **Update your server**, that version of the app needs something the old server doesn't have, so some features won't work until you update.

## Email intake

Two ways to get shipping emails to Inbound. Pick one.

### Gmail forwarding (needs a domain on Cloudflare)

Cloudflare Email Routing only works on a domain whose DNS is on Cloudflare. The examples use `example.com`.

1. Cloudflare dashboard → **your domain → Email → Email Routing**. Enable it. Under **Settings → Subdomains**, add one for Inbound (for example `track.example.com`), which adds its MX/SPF records.
2. **Routing rules → Custom address:** pick a hard-to-guess address, like `pkg-x7k2q9@track.example.com` → action **Send to a Worker** → `inbound`. Enter the same address in the app under **Settings → Shipping emails → Forward to**.
3. Gmail → Settings → **Forwarding and POP/IMAP → Add a forwarding address** → that address. Enter your Gmail address under **Forwarded from**, so Inbound accepts mail from it. Gmail sends a confirmation email, and the web app's **Settings → Recent emails** shows the code and confirm link.
4. Create a Gmail **filter** that forwards only shipping mail: Gmail search bar → **Show search
   options** → paste this into **Has the words** → **Create filter** → **Forward it to** the address
   above. This is the exact filter Dave uses:
   ```
   {from:ups.com from:fedex.com from:usps.com from:shipment-tracking@amazon.com from:auto-confirm@amazon.com from:order-update@amazon.com from:shipping.amazon.com from:pirateship.com subject:"has shipped" subject:"has been shipped" subject:"on its way" subject:"just shipped" subject:"on the way" subject:"shipment from order" subject:"tracking number" subject:"out for delivery" subject:"has been delivered" subject:"return label" subject:"shipping confirmation" subject:"shipment notification"}
   ```
   - The braces mean "any of these": mail from a carrier, Amazon's shipping senders or Pirate Ship,
     *or* any sender with one of those subjects (that's how store emails from Shopify, Etsy, TikTok
     and others get in).
   - `from:usps.com` also covers Informed Delivery's daily digest.
   - Missing an email? Search Gmail for its subject, and add a `subject:"…"` phrase for it. Forwarding
     too much is fine: Inbound ignores mail that has no tracking number or order.

### The Gmail script (no domain needed)

A short Google Apps Script runs in your own Google account every 5 minutes and sends new shipping
emails to your server. It holds a key that can only send emails in, never your password.

1. Open the web app → **Settings → Shipping emails → Gmail script → Set up**.
2. Follow the three steps there: open a new Apps Script project (signed in to the Gmail that gets your
   shipping mail), paste the script, choose **setup** and press **Run**, then allow access.
3. Settings shows **Sending** with the time of the last email once one comes through. The first run
   also sends the last two days of shipping mail.

It searches with the same filter as above; to catch more, add a `subject:"…"` phrase to `QUERY` at
the top of the script. If you change `APP_PASSWORD`, copy the script from Settings again.

Using both is harmless: an email that arrives twice is only read once.

### Recommended: the carriers' own delivery emails

Sign up for these free services with your home address. They email you when a package to your
address ships, is out for delivery and is delivered, and Inbound reads those emails. That keeps
packages updating even for a carrier Inbound can't track live (USPS's free API only tracks your own
labels; UPS doesn't give API keys to personal accounts):

- **USPS Informed Delivery**: [informeddelivery.usps.com](https://informeddelivery.usps.com)
- **UPS My Choice**: [ups.com/mychoice](https://www.ups.com/mychoice)
- **FedEx Delivery Manager**: [fedex.com/deliverymanager](https://www.fedex.com/en-us/delivery-manager.html)

Turn on email alerts for each. The filter above already includes their senders.

## Sharing your server

Each person you add under **Settings → People** gets a forwarding address on your Inbound
subdomain, like `jane-k3x9pq@track.example.com`. So mail to new addresses reaches the Worker
without a rule for each one, turn on the catch-all once:

1. Cloudflare dashboard → **your domain → Email → Email Routing → Routing rules**.
2. **Catch-all address** → **Edit** → action **Send to a Worker** → `inbound` → **Save**, and make
   sure it's turned on.

The Worker accepts only addresses that belong to someone on the server and turns away the rest.
Your own custom address keeps working as before. If the dashboard shows no on/off switch for the
catch-all, Cloudflare's API can turn it on:
`PUT /zones/<zone id>/email/routing/rules/catch_all` with
`{"enabled": true, "matchers": [{"type": "all"}], "actions": [{"type": "worker", "value": ["inbound"]}]}`.

Sign in with Apple works with the published Inbound apps as they are. If you build the apps under
your own bundle ID, set the Worker variable `APPLE_AUDIENCE` to it.

## Testing an email without forwarding

Save any email as `.eml` (Gmail: ⋮ → *Download message*) and replay it:

```bash
curl -u x:$APP_PASSWORD --data-binary @message.eml "https://<worker-url>/api/ingest?dry_run=1"
```

Leave off `?dry_run=1` to save the result for real. Locally, `npm run parse -- message.eml` runs the same parser, and `node src/cli/peek-email.ts message.eml "regex"` shows the text the parser sees.

## Archiving

**Mark delivered** archives a package right away. Packages the carrier reports delivered move to the Archive on their own a day after delivery (checked every 15 minutes). To change the delay, set `AUTO_ARCHIVE_DAYS` under `vars` in `wrangler.jsonc` (`"0"` turns it off) and redeploy.

## Importing history from Deliveries

In Deliveries, export your packages (a `.deliveries` file), then in Inbound click **+ Add → Import from Deliveries**. The page uploads it in batches of about 40 (a 1,600-package export is ~40 small requests), which keeps each request inside Workers' free-plan limits; `POST /api/import` accepts any slice of the export's JSON array.

Amazon entries carry an order number rather than a tracking number, so they're stored as history but never tracked. Entries with neither (stray emails Deliveries captured) are left out, and the same tracking number added twice is merged.

Archived and delivered packages land in the **Archive** tab and are never polled. The first time you open one, Inbound asks the carrier once (free APIs only, never 17TRACK); if the carrier answers with a newer package that reused the number, the imported history is kept. Only unarchived packages from the last 45 days are tracked normally. Re-importing the same file skips what's already here. Add `?dry_run=1` to preview.

## Local development

```bash
npm run dev            # http://localhost:8787 with a local D1; secrets come from .dev.vars
```
