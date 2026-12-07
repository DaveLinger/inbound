# Sharing a server (multi-user plan)

Status: phase 1 (data model and scoping) deployed. Phase 2 (sign-in, people, addresses, shared keys) deployed. Phase 3 (Sign in with Apple) server deployed; capability on and apps signed with it, not yet tried end to end with a real Apple Account. Phase 4 (app screens: People, account, shared keys) built in the apps, not yet in a TestFlight build; its one server tweak (marking "this device" in sign-ins) not yet deployed. Phase 5 not started. Self-hosting stays the default and doesn't change: a server with one
person works exactly as it does today, with its password and nothing new to set up.

## What it is

The person who runs a server (the **owner**) can add a few other people: friends and family,
about a dozen at most. Each person gets:

- their own sign-in: Sign in with Apple in the apps
- their own forwarding address, packages, archive, notifications and settings
- the owner's carrier and Claude keys, unless they add their own

To join, a friend installs the app from TestFlight, opens the invite link the owner sends, and
taps Sign in with Apple. Nobody needs an Apple developer account, a Cloudflare account or a
password.

Nothing is shared between people except the keys. The owner can technically read every row in
the database, and the join screen says so in one line.

## Why one shared Worker, not one deploy per person

Cloudflare's free plan allows 5 Cron Triggers and 10 D1 databases per account, so a dozen
separate deploys don't fit. One Worker with one database and a `user_id` on the rows does:
1 cron, 1 database (500 MB cap; today's database holds 1,500 packages in about 1.4 MB). It also
means one deploy, one migration run and one poller.

Docker or Kubernetes on a VPS was considered. It would mean rewriting the Cloudflare-specific
parts (D1, the email handler, cron) and running a server. That's only worth it to leave
Cloudflare for other reasons.

## Data model

New tables:

```sql
CREATE TABLE users (
  id             INTEGER PRIMARY KEY,
  name           TEXT NOT NULL,            -- "Mom"; also the first name the email parser uses
  is_owner       INTEGER NOT NULL DEFAULT 0,
  apple_sub      TEXT UNIQUE,              -- Sign in with Apple's stable user ID
  password_hash  TEXT,                     -- optional: the App Review account, fallback sign-in
  ingest_address TEXT UNIQUE,              -- this person's forwarding address
  created_at     TEXT NOT NULL,
  disabled_at    TEXT
);

CREATE TABLE sessions (                    -- one per signed-in device or browser
  token_hash   TEXT PRIMARY KEY,           -- SHA-256 of the bearer token; the token itself is never stored
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label        TEXT,                       -- "Dave's iPhone", "Web"
  created_at   TEXT NOT NULL,
  last_used_at TEXT
);

CREATE TABLE invites (
  code_hash  TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,                -- 7 days
  used_at    TEXT
);
```

The migration creates user 1 as the owner, with `name` taken from `OWNER_NAME` and
`ingest_address` from `INGEST_ADDRESS`. Every existing row becomes that user's.

`user_id INTEGER NOT NULL DEFAULT 1` goes on:

| Table | How |
|---|---|
| shipments | `ADD COLUMN` |
| emails | `ADD COLUMN` |
| devices | `ADD COLUMN` (handle stays the key; it's already unique per device) |
| ai_usage | `ADD COLUMN` |
| settings | rebuild with key `(user_id, key)`; user 1's rows are the shared ones |
| client_state | rebuild with key `(user_id, key)` |
| notify_state | rebuild with key `(user_id, key)` |

Two tables are reached through a parent instead of getting the column: `events` (through
`shipment_id`) and `pending_notifications` (through `handle`). Every query that touches them
already joins the parent or starts from a known shipment or device.

Indexes: `shipments(user_id, archived_at)` and `emails(user_id, received_at)`. The poller's
`next_poll_at` index stays global, because the poller works across everyone.

## Keeping people apart

This is the risky part. One forgotten `WHERE user_id = ?` shows one person's packages to
someone else. To make that hard to get wrong:

1. **Every function in `db.ts` takes `uid` as its first argument.** No default value, so a
   missed call site won't compile.
2. **The request carries the user.** Auth middleware resolves the session to a user and sets
   `c.get("user")`. Handlers never read a user ID from the request body or URL.
3. **IDs from the URL are checked against the user.** `/api/shipments/:id` loads the row with
   `WHERE id = ? AND user_id = ?` and returns 404 when it's someone else's, same as a missing
   row.
4. **A two-person test suite.** It seeds two users and calls every API route as user B,
   checking that nothing from user A comes back and nothing of A's can be changed. The route
   list is built from the router, so a new route without a test fails the suite.
5. **A SQL check.** A test reads every SQL string in `src/worker` and fails when a query on a
   per-user table has no `user_id` condition. Queries that are meant to cover everyone, like the
   poller's due list, carry a marker comment.

The poller and the notifier are the code paths that work across all users. They pick up each
package's `user_id` from the row and pass it down.

## Signing in

### Sign in with Apple (the apps)

- The app uses `ASAuthorizationAppleIDProvider` and sends Apple's identity token to
  `POST /api/auth/apple`.
- The server checks the token with WebCrypto against Apple's public keys
  (`https://appleid.apple.com/auth/keys`, cached for a day):
  - issuer `https://appleid.apple.com`
  - audience = the app's bundle ID (`APPLE_AUDIENCE`, default `dev.linger.inbound`)
  - not expired
  - nonce matches the one the app sent
- The server finds the user by `apple_sub`, makes a session and returns a bearer token. The app
  keeps the token in the Keychain where it keeps the password today.
- First time: the request also carries an invite code. The server checks it is unused and not
  expired, saves `apple_sub` on that user and marks the invite used.
- Apple's `sub` is the same for a person across every server, as long as they use the same app
  build. So self-hosters on the TestFlight build get Sign in with Apple too.
- One-time setup in the Apple developer portal: turn on the Sign in with Apple capability for
  `dev.linger.inbound`. The owner does this; Claude doesn't change portal settings. After that,
  the apps get the `com.apple.developer.applesignin` entitlement; until then the button shows
  but Apple refuses the sign-in.
- `GET /api/auth/invite?code=` tells the join screen whose server it is without using the code.
- A used invite is fine for someone already signed in with that Apple ID (they opened the link
  again). A new invite moves a person to a new Apple ID. An Apple ID already tied to someone
  active on the server can't join as a second person.

### Passwords (owner, App Review, fallback)

- The owner's sign-in doesn't change: `APP_PASSWORD`, with any username, is user 1. The apps
  and existing scripts keep working.
- The owner can give a person a password (the App Review account uses one), with any username.
  The server makes it up (20 random characters) and shows it once. Because it's long and random,
  a plain SHA-256 is enough to store it, and it costs no CPU time the way a slow hash would on
  the free plan's 10 ms per request.
- Friends don't use the web page; it stays the owner's, with the same cookie as today.
- Beta App Review gets a reviewer user with a password and a few sample packages.
- Sign in with Apple on the web isn't needed: friends don't use the web page.

### Invites

- The owner adds a person in Settings → People: name, then **Share invite**.
- The invite is a one-time code in a link: `inbound://join?server=<url>&code=<code>`. The
  custom scheme works on every self-hosted domain without per-domain setup.
- The code expires after 7 days. A new invite replaces the old one, and it also works to move
  someone to a new Apple ID.
- If the app isn't installed, the link fails. The share text says "Install Inbound from
  TestFlight first" with the public TestFlight link.

## Forwarding addresses

- Each user gets `<name>-<random>@<the server's email domain>`, for example `mom-x7k2q9@…`: their
  first name (or email prefix), lowercased and stripped to letters and digits, plus 6 random
  characters so it can't be guessed. Generated when they're added and shown in their Settings
  with the copy button.
- Email Routing: one catch-all rule on the domain sends everything to the Worker. The free plan
  allows 200 rules per domain, so one rule per address would also fit.
- `handleEmail` looks up the recipient in `users.ingest_address` and rejects unknown addresses,
  as it does today for anything but `INGEST_ADDRESS`. Disabled users are rejected too.
- The forwarder check (`FORWARDER`) and the name the parser looks for (`OWNER_NAME`) become
  per-user settings, so Pirate Ship "to me" labels and inbound and outbound direction work for
  each person.
- The Gmail Apps Script route gets a per-user key, derived from the server secret and the user
  ID instead of from `APP_PASSWORD` alone.

## Settings and keys

`withSettings(env)` becomes `withSettings(env, uid)` and layers values:

1. Worker secrets and vars (the owner's deploy settings; the strongest, as today)
2. the user's own saved values
3. for keys only: the owner's saved keys, if the owner shares them

- Per-person values: `FORWARDER`, `OWNER_NAME` (defaults to the user's name),
  `PICKUP_IS_DELIVERED`. The forwarding address is set by the server, not typed.
- Keys: FedEx, UPS, USPS, 17TRACK, Anthropic.
  - The owner gets a switch per key, **Share with people on this server**, on by default. So the
    owner can share FedEx and 17TRACK but not Anthropic, for example.
  - A person's own key always wins over the owner's.
  - Settings shows a person "Using Dave's key" or "Your key".
  - People can't see or copy the owner's key values. The API never returns key values to anyone.
- Encryption: keys are encrypted with a key derived from `APP_PASSWORD` today, and stay that
  way. Each user's rows use the same server key with the user ID mixed in. Changing
  `APP_PASSWORD` still means re-entering keys, now for everyone, so the Settings help for that
  says so.
- Claude spend: `ai_usage` per user. The owner's Debug view shows spend per person. A monthly
  cap per person is possible later; not needed for a dozen people at a fraction of a cent an
  email.
- 17TRACK's free credits are one pool. When it runs out, packages fall back to the apps, as
  today.

## Polling, apps and notifications

- **Poller:** unchanged in shape. It takes up to 25 due packages per run, oldest first, from
  everyone, and leftovers go to the next run. Each package is polled with its user's settings,
  cached per user for the run. Expected load for a dozen people is about 30 lookups an hour,
  against a ceiling of 100 an hour (25 per run, every 15 minutes).
- **Free plan limit:** 50 outside requests per run. Lookups, push relay calls and Claude calls
  all count, and the 25-package cap already leaves room. If it gets tight, notifications can go
  out in the next run instead of the same one.
- **Amazon and carrier-page checks:** the queues (`/api/client/queue`, `/api/client/web/queue`)
  return only the signed-in user's packages. Each person's phone or Mac reads their own Amazon
  account and pages, so this part grows on its own and no Amazon sign-in leaves anyone's device.
- **Push:** `devices.user_id` ties each device to a person. A change to a package notifies only
  its owner's devices. The relay doesn't change; it already sends per device.
- **Dashboard and history:** every query is scoped, including the 12-month chart and "most
  active month".

## Apps

- **Sign-in screen:** server URL, then **Sign in with Apple** or **Use a password**. A join link
  fills in the server and code and goes straight to Sign in with Apple.
- **Join screen:** "<Owner> runs this server and can see your packages." Then Sign in with
  Apple.
- **Settings → People** (owner only, hidden until there's a second person or the owner taps
  **Add a person**):
  - the list of people, with when each was last active
  - Add, Share invite, Remove, Restore
  - Remove asks first, then disables the person for 30 days: their sessions end, their forwarding
    address rejects mail, their packages stop being polled. Restore undoes it within the 30 days.
    After that, the cron deletes their packages, emails, devices and settings.
- **Settings → Account:** your name, forwarding address, Sign out, and a list of signed-in
  devices you can sign out of.
- **Settings → Keys:** per key, "Using <owner>'s key" or "Your key", with a button to add your
  own key or remove it.
- **Copy:** keep it minimal, like the rest of Settings: labels, no paragraphs.

## Phases

1. **Data model and scoping.** Users table with user 1 as owner, `user_id` columns, `uid` through
   `db.ts` and the API, the two-person tests and the SQL check. Nothing visible changes; deploy
   and confirm the live server behaves the same.
2. **Sessions, people and addresses.** Sessions table and bearer tokens (basic auth with
   `APP_PASSWORD` still works), per-user passwords, users and invites API, per-user forwarding
   addresses and the catch-all, per-user settings with shared keys, per-user Gmail script key,
   disable and 30-day delete.
3. **Sign in with Apple.** Turn on the capability (owner), `/api/auth/apple`, the app's sign-in
   and join screens, invite links.
4. **App screens.** People, Account, keys labels. TestFlight build.
5. **External TestFlight.** Reviewer user with sample packages, public TestFlight link, Beta App
   Review.

Phases 1 and 2 each end with a deploy, and Dave gives the OK for each. Phase 1 is the largest
and touches nearly every query; the rest is mostly new code.

## Decisions (Dave, 2026-12-06)

- **Remove a person:** disable for 30 days, then delete. Restore works until then.
- **Key sharing:** one switch per key.
- **Address format:** the person's first name or email prefix, plus a random part.
- **Web page:** owner only. Friends use the apps. Per-user passwords exist for the App Review
  account (and as a fallback sign-in in the apps).

Milestone before this work: git tag `single-user`.
