# Deploying Inbound to Cloudflare

Everything runs on Cloudflare's free tier: one Worker (web UI, API, poller every 15 min, email intake) and a D1 database.

## One-time setup

The `npx wrangler` commands use the version pinned in this project, so a global install isn't required (though it's fine to have one).

1. **Sign in** (opens a browser):
   ```bash
   npx wrangler login
   ```
2. **Create the database** and copy the printed `database_id` into `wrangler.jsonc`:
   ```bash
   npx wrangler d1 create inbound
   ```
3. **Create the tables** (re-run after pulling new files in `migrations/`):
   ```bash
   npm run db:migrate:remote
   ```
4. **Set secrets.** Each command prompts for the value, so nothing lands in shell history.
   ```bash
   npx wrangler secret put APP_PASSWORD
   npx wrangler secret put INGEST_ADDRESS     # a private address
   npx wrangler secret put FORWARDER          # the Gmail address that forwards
   npx wrangler secret put OWNER_NAME         # your name; spots gifts shipping to someone else
   npx wrangler secret put FEDEX_CLIENT_ID
   npx wrangler secret put FEDEX_CLIENT_SECRET
   npx wrangler secret put USPS_CLIENT_ID
   npx wrangler secret put USPS_CLIENT_SECRET
   npx wrangler secret put ANTHROPIC_API_KEY  # optional, enables Claude parsing
   ```
   Add `UPS_CLIENT_ID` / `UPS_CLIENT_SECRET` once UPS approves the app.

   **Optional 17TRACK fallback:** for numbers a carrier API won't serve (UPS with no credentials, USPS's 403 access controls). Create an account at [api.17track.net](https://api.17track.net), copy the security key from the dashboard settings, then:
   ```bash
   npx wrangler secret put SEVENTEEN_TRACK_KEY
   ```
   Each number Inbound hands to 17TRACK spends one credit (new accounts get 200, once). Only undelivered packages under 30 days old that the carrier refused are sent there. Check the balance at `/api/17track/quota`.
5. **Deploy**:
   ```bash
   npm run deploy
   ```
   It's served at **https://inbound.linger.dev** (a Workers custom domain, set in `wrangler.jsonc`). Sign in with any username and `APP_PASSWORD`.

   Cron triggers need the account to have a `workers.dev` subdomain even though Inbound doesn't use it. If deploy says *"You need a workers.dev subdomain"*, open **Workers & Pages** in the Cloudflare dashboard once (that creates one), then run `npm run deploy` again.

## Email intake

1. Cloudflare dashboard → **linger.dev → Email → Email Routing**. Enable it. Under **Settings → Subdomains**, add `track.linger.dev`, which adds its MX/SPF records.
2. **Routing rules → Custom address:** a private address → action **Send to a Worker** → `inbound`.
3. Gmail → Settings → **Forwarding and POP/IMAP → Add a forwarding address** → a private address. Gmail sends a confirmation email, and Inbound's **Emails** tab shows the code and confirm link.
4. Create a Gmail **filter** that forwards only shipping mail: Gmail search bar → **Show search
   options** → paste this into **Has the words** → **Create filter** → **Forward it to** the address
   above. This is the exact filter Dave uses:
   ```
   {from:ups.com from:fedex.com from:usps.com from:shipment-tracking@amazon.com from:auto-confirm@amazon.com from:order-update@amazon.com from:shipping.amazon.com from:pirateship.com subject:"has shipped" subject:"on its way" subject:"just shipped" subject:"on the way" subject:"shipment from order" subject:"tracking number" subject:"out for delivery" subject:"has been delivered" subject:"return label" subject:"shipping confirmation" subject:"shipment notification"}
   ```
   - The braces mean "any of these": mail from a carrier, Amazon's shipping senders or Pirate Ship,
     *or* any sender with one of those subjects (that's how store emails from Shopify, Etsy, TikTok
     and others get in).
   - `from:usps.com` also covers Informed Delivery's daily digest.
   - Missing an email? Search Gmail for its subject, and add a `subject:"…"` phrase for it. Forwarding
     too much is fine: Inbound ignores mail that has no tracking number or order.

## Testing an email without forwarding

Save any email as `.eml` (Gmail: ⋮ → *Download message*) and replay it:

```bash
curl -u x:$APP_PASSWORD --data-binary @message.eml "https://<worker-url>/api/ingest?dry_run=1"
```

Leave off `?dry_run=1` to save the result for real. Locally, `npm run parse -- message.eml` runs the same parser, and `node src/cli/peek-email.ts message.eml "regex"` shows the text the parser sees.

## Archiving

**Mark delivered** archives a package right away. Packages the carrier reports delivered move to the Archive on their own 3 days after delivery (checked every 15 minutes). To change the delay, set `AUTO_ARCHIVE_DAYS` under `vars` in `wrangler.jsonc` (`"0"` turns it off) and redeploy.

## Importing history from Deliveries

In Deliveries, export your packages (a `.deliveries` file), then in Inbound click **+ Add → Import from Deliveries**. The page uploads it in batches of about 40 (a 1,600-package export is ~40 small requests), which keeps each request inside Workers' free-plan limits; `POST /api/import` accepts any slice of the export's JSON array.

Amazon entries carry an order number rather than a tracking number, so they're stored as history but never tracked. Entries with neither (stray emails Deliveries captured) are left out, and the same tracking number added twice is merged.

Archived and delivered packages land in the **Archive** tab and are never polled. The first time you open one, Inbound asks the carrier once (free APIs only, never 17TRACK); if the carrier answers with a newer package that reused the number, the imported history is kept. Only unarchived packages from the last 45 days are tracked normally. Re-importing the same file skips what's already here. Add `?dry_run=1` to preview.

## Local development

```bash
npm run db:migrate:local
npm run dev            # http://localhost:8787; secrets come from .dev.vars
```
