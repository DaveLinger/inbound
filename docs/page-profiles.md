# Reading pages on the device (page profiles plan)

Status: not started. Nothing here changes how a server with carrier keys tracks packages: the
carrier APIs and 17TRACK stay first. This is about the pages the apps read when those can't help,
and Amazon.

## What it is

The iPhone and Mac apps read two kinds of web pages in a hidden web view: Amazon's order and
tracking pages (signed in to Amazon in the app), and carrier tracking pages (USPS, UPS, FedEx)
for packages the server can't track itself. With no carrier or 17TRACK keys, that's every
package.

When a site changes its layout, today's reads either fail or return the wrong thing, and the fix
is an app update that everyone has to install. This plan:

1. Puts what the page script reads (its selectors) in **page profiles** the server hands out, so a
   layout change is a server change.
2. Moves all interpreting to the server, Amazon included, so a wording change is a server change.
3. Has the server **notice** when reads stop making sense, and **tell the operator**.
4. Has the server keep a trimmed **sample** of a page it couldn't read, ask **Claude Sonnet** for a
   corrected profile, test it against the sample, and offer it for **one-tap approval**.

The last part is the point: most site changes get noticed, diagnosed and fixed without the
operator opening the page, and without an app update.

## Where things stand

- **Carrier pages:** the app's page script (`apps/Inbound/Inbound/Web/`) pulls raw strings; the
  server interprets them (`src/carriers/web-read.ts`). Wording changes are already a deploy. The
  selectors are in the app.
- **Amazon:** the page script (`AmazonWeb.swift`) and the interpreting (`AmazonParse.swift`) are
  both in the app. The app posts finished fields to `/api/shipments/:id/client-update`.
- **Queues:** `/api/client/web/queue` and `/api/client/amazon/queue`, each with its own claim,
  pause and result endpoint. Silent pushes wake iPhones for both (`src/worker/wake.ts`).
- **Telling someone:** "service" notifications already exist (`detectService` in
  `src/worker/notify-core.ts`): a key turned down, 17TRACK out of credits, the apps gone quiet.
  They come from `client_state` keys.

## Decisions

### Profiles come from the person's own server, not GitHub

The app already trusts its server with everything. Profiles live in the repo
(`src/profiles/*.json`), ship with the server, and reach self-hosted servers through the daily
**Update from Inbound** Action like any other fix. On Dave's server a deploy is enough. No new
place to host files and no new thing to trust.

### Profiles are data, not code

Amazon pages are read inside the person's signed-in Amazon session. A server that could send
JavaScript could read their whole account or place orders, so a compromised server (or repo)
would be a much bigger problem than it is today. A profile is a JSON list of selectors and field
names; one fixed reader built into the app applies it. The worst a bad profile can do is read the
wrong text, and the server already validates everything that comes back. It also keeps App Review
simple: nothing downloaded runs as code.

A profile has:

- `id` and `version` ("usps", 7)
- `match`: which URLs it's for
- `fields`: name → selector list, first match wins (`headline`, `eta`, `summary`)
- `rows`: a row selector and per-row field selectors (scan date, time, message, location), and
  the date-header pattern Amazon uses
- `items` (Amazon): the link pattern, where the name and picture are, and which containers to skip
  (ads, recommendations)
- `words`: phrases → status ("Arrived at USPS Regional Facility" → in transit), so most wording
  changes are data too. The parser's built-in rules still run; `words` adds to them.
- `walls`: text that means a robot check, signed out, or "not found"

### One pipeline for every page

One queue, `GET /api/client/pages/queue`, hands out jobs: `{ id, url, profile, version }`. The app
loads the URL, applies the profile, and posts the raw strings to
`POST /api/shipments/:id/page-read` with the profile id and version it used. The server picks the
parser for that profile, applies the result, and judges the read (below).

What stays per source is policy, on the server: Amazon every 30 minutes and only while signed in;
carrier pages on the package's polling schedule; a pause after a robot check. Amazon results can
still carry a carrier and number, which moves the package to carrier tracking, plus the item
list.

Older app builds keep using today's endpoints until most people have updated; then those go.

### The app caches profiles

The app fetches profiles at launch and once a day (`GET /api/client/profiles`, with an ETag), and
falls back to the profiles built into it when the server is older or unreachable. A server that
doesn't serve profiles yet gets today's behavior.

### Every read gets a verdict

The server already knows when a read is wrong: no rows, dates it can't place, a status it doesn't
know, an item list that's empty on an order page, a number that fails its check digit, or a page
that was clearly the right one but matched nothing. Each read is judged:

- `ok`
- `wall` (robot check, signed out, not found): the site's doing, not the profile's
- `unhandled`: the page loaded and the profile didn't fit

Only `ok` reads change a package. `unhandled` reads are counted per profile and version, and
never saved as data.

The verdict is ordinary code: the same checks the parser runs anyway, at no cost. **No read goes
to an LLM.** Claude is only asked once the code has seen a profile fail repeatedly (see *Sonnet
suggests*), at most once per profile per day.

### Samples, with care

These pages hold names, addresses, order contents and sometimes the last digits of a card. So:

- The server asks for a sample; the app never sends one on its own. The app keeps the page open
  until the server answers its read. If the verdict is `unhandled` and the server wants a sample,
  the answer says `sample: true`, and the app trims the page and posts it to
  `POST /api/shipments/:id/page-sample` before moving on. Every other read sends only the
  strings, as today.
- The server asks only when it has no current sample for that profile and version: at most one
  per profile per day per person, and none once it has three for the version it's fixing.
- The app trims it before sending: no scripts, styles, images or form values; only the
  attributes selectors use (`id`, `class`, `data-*`, `aria-label`, link paths); text capped at
  about 100 KB.
- Samples stay on the person's own server (for friends, the server they joined: the join screen
  already says its operator may see their packages for bug tracking) and are deleted after 30
  days, or as soon as a profile that reads them is approved.
- **Settings → Send page samples**, on by default, with a switch to turn it off per person.

### Sonnet suggests, the operator approves

When a profile crosses the "pages changed" line below (3 `unhandled` reads across 2 or more
packages in 24 hours, or half its reads that day) and the server has a sample the current profile
can't read, the server asks Claude Sonnet (`claude-sonnet-5-5`), with the owner's Anthropic key, for a corrected profile. It sends the
current profile, the sample, the profile format, and what the parser needs from each field, and
asks for structured output in the profile format.

The server doesn't trust the answer: it runs the suggested profile through the real parser
against every stored sample for that profile, and against the samples the old profile still
reads (kept as fixtures), and keeps it only if every one comes back `ok` with sensible fields.
Then it tells the operator a fix is ready.

Approving makes it the server's active profile for that id: an **override** stored in the
database, ahead of the bundled one. No deploy, no app update; devices pick it up on their next
daily fetch, or right away after a silent push. The previous version is kept, and an approved
profile that starts failing is rolled back on its own, with a notice.

An override is dropped when a server update brings a bundled version newer than the one it
replaced, so the repo's fix wins once it arrives. **Copy as file** on the review screen gives the
JSON to commit to the repo, which is how a fix reaches everyone else's servers.

Limits: at most one suggestion per profile per day and five a day in all, each one recorded in
`ai_usage` like Haiku's. Without an Anthropic key the server still detects and notifies; it just
doesn't suggest.

### Telling the operator

The **operator** is the server's owner (user 1). Friends never get these: their reads just fail
quietly and come right once the operator approves a fix.

Three notices, each through the existing "service" notification (a `client_state` key per
profile, so each sends once, not on every failed read):

| When | Title | Detail |
| --- | --- | --- |
| A profile has 3 `unhandled` reads across 2 or more packages in 24 hours, or half its reads that day | "USPS pages changed" | "The app couldn't read 4 USPS pages today. Inbound is working on a fix." (or "…Turn on Claude in Settings to get a suggested fix.") |
| Sonnet's suggestion passed its tests | "USPS fix ready" | "Review it in Settings → Page reading." |
| No suggestion passed, or an approved one was rolled back | "USPS pages need a look" | "Inbound couldn't work out the new page. It saved samples in Settings → Page reading." |

The notification opens **Settings → Page reading** (owner only, in the apps and on the web):

- each profile with its version, last good read, and today's `ok` / `unhandled` / `wall` counts
- a waiting fix: what changed in the profile, and, for each sample, the fields the old profile
  read next to the ones the new one reads
- **Approve**, **Reject**, **Copy as file**
- the samples, to open as text, and **Delete samples**

The web page shows the same section, so the operator can review from a computer.

## Old apps, old servers

Self-hosted servers update themselves daily, and people update their apps whenever they like, so
every mix has to keep working while it lasts. That includes one person with two devices on
different app versions.

### The server says what it can do

`GET /api/status` gains `features: ["pages"]` (later `"page-samples"`), next to the
`server_version` it already reports. The app goes by the feature list, not the number, so a
feature can't be assumed just because a server is newer. `server_version` goes up by one when
phase 1 ships, as usual, so the apps say **Server update available**.

### New server, old app

Everything the app uses today stays, behaving as it does now: `/api/client/web/queue`,
`/api/shipments/:id/web-read`, `/api/client/amazon/queue`, `/api/client/amazon/state` and
`/api/shipments/:id/client-update`, with Amazon still arriving as parsed fields.

- The old and new queues share one claim, so an old Mac and a new iPhone on the same account
  never read the same package at once.
- Silent pushes keep today's payload (`wake: "web" | "amazon"`, `amazon: 1`), which both old and
  new apps understand.
- Verdicts apply to old routes as far as they can: carrier pages arrive as raw strings, so they
  get the full checks; Amazon's parsed fields get the checks that still make sense (no items, a
  bad number). Old apps can't send samples, so only new apps' reads feed Sonnet. An old-app
  failure still counts toward the "pages changed" notice.
- Overrides and new bundled profiles only reach new apps. Carrier wording fixes in `words` reach
  old apps too, since their carrier pages are interpreted on the server.

### New app, old server

- No `"pages"` in the feature list, or no feature list at all: the app uses its built-in page
  scripts, today's endpoints, and its own Amazon parsing, exactly as the current build does. So
  `AmazonParse.swift` stays in the app until old routes go.
- The app checks the feature list at launch and whenever it reloads settings, so it switches to
  the new routes as soon as the server updates, without a relaunch.
- A new route answering 404 (a server rolled back, say) sends the app back to the old routes
  until the next check.

### Removing the old routes

- The server records, per route, when it was last used (in `client_state`, owner-visible under
  **Settings → Page reading**), so the operator can see when nothing uses the old routes.
- After two app releases with the new routes, and when the old routes have gone unused for 30
  days on Dave's server, a release removes them and raises `minServerVersion` in the app. An app
  that meets an older server then shows **Update your server**, the notice that already exists.
- Apps from before then get a 410 from the old routes with the message "Update the Inbound app".
  Before removing anything, check where those builds show a route's error, so the message is seen
  rather than failing silently.

### Tests

The Node tests run each old route against the new server, and each new route, with a mixed pair
of devices on one account. The app gets a switch in Developer mode to force the old routes, so
the old path stays easy to check by hand.

## Phases

### Phase 1: profiles and one pipeline (server, then one app update) — built 2026-12-08

- Profile format and the bundled profiles, written from today's page scripts: amazon-order,
  amazon-tracker, usps, ups, fedex (`src/pages/profiles.ts`). The app's `PageReaderTests` run
  the real reader on made-up pages with them; a Node test keeps the app's copy
  (`InboundTests/profiles.json`) in step.
- Amazon interpreting moves from `AmazonParse.swift` to the server (`src/pages/read.ts`), behind
  the same tests.
- `GET /api/client/profiles` (ETag), `GET /api/client/pages/queue` (`amazon=1`, `carriers=0`),
  `POST /api/shipments/:id/page-read`; `features: ["pages"]` in the status.
- The app: one generic reader that applies a profile (`Web/PageReader.swift`), profiles cached
  and refreshed about daily. With no profiles, or a server without `pages` (or one that answers
  the page routes with 404), it falls back to its old built-in scripts and the old routes, not to
  built-in profiles. Both wake paths (`web`, `amazon`) go through the same checkers, so they use
  the new path whenever the server has it.
- Today's endpoints stay for older builds, and the app keeps its old path for older servers (see *Old apps, old servers*).

### Phase 2: verdicts and the first notice (server only)

- A verdict for every read; `unhandled` reads counted per profile and never applied.
- The "pages changed" notice to the operator.
- The read-only **Settings → Page reading** list.

### Phase 3: samples (server, small app update)

- `page_samples` table, the 30-day purge, the per-person switch.
- The page-read answer asks for a sample when the server wants one; the app trims the page it still has open and posts it.

### Phase 4: Sonnet suggestions and approval

- The Sonnet call, the replay tests, overrides with rollback.
- "Fix ready" and "need a look" notices, and the review screen with Approve, Reject and
  Copy as file.

### Phase 5: later, if wanted

- Sending an approved fix upstream as a pull request from the server, instead of Copy as file.
- Letting self-hosted servers report "this profile changed" to the project, without samples.

## Open questions

- Is "Send page samples" on by default for friends, or only for the owner?
- Should a fix ever apply without approval, for example when every stored sample passes and only
  selectors changed? (Suggested answer: no, at least until there's a track record.)
- Does the Mac app get the review screen in phase 4, or only the web page and iPhone?
