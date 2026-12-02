# Phase 0: carrier API credentials (app name: **Inbound**)

Goal: each carrier returns real tracking data for one of your packages.

```bash
cp carriers.env.example .env      # then fill in the keys below
npm run track -- --save <ups#> <fedex#> <usps#>
```

`--save` writes each raw response to `fixtures/live/` (gitignored). In Phase 1, scrubbed copies of those files become test fixtures.

---

## UPS: developer.ups.com

1. Sign in at **developer.ups.com** with your ups.com login (create one if needed).
2. **Create Application** → choose *"I want to integrate UPS technology into my business"* (or similar). For the "how will you use it" question, describe a personal app that tracks your own incoming packages.
3. The app needs a UPS **account number** linked to it. If you don't have one, the portal walks you through opening one. That's free, and it doesn't commit you to shipping anything.
4. Add the **Tracking** product to the app.
5. Copy **Client ID** and **Client Secret** into `.env` as `UPS_CLIENT_ID` / `UPS_CLIENT_SECRET`.

Tracking packages that merchants shipped to you should work by number alone. Phase 0 is where we confirm that.

## FedEx: developer.fedex.com

1. Sign in at **developer.fedex.com** with a fedex.com user ID.
2. **My Projects → Create API Project**.
3. Choose **Track API**. It has to be in its own project; you can't combine it with other APIs.
4. Link a **FedEx account number**. If you don't have one, open a free account at fedex.com → *Open an Account*. Fill in nickname and billing address.
5. Accept the license, including the "I won't sell or distribute" acknowledgement, which is fine for a personal app.
6. The project starts with **Test** keys. Request **Production** keys from the project page; test keys only return canned sandbox data.
7. Copy the production **API Key** → `FEDEX_CLIENT_ID` and **Secret Key** → `FEDEX_CLIENT_SECRET`.

## USPS: developers.usps.com

1. Sign in at **developers.usps.com** with a USPS.com Business account (Business Customer Gateway). A free personal-business account works.
2. **Apps → Add App**, then add the **Tracking** API product to it.
3. Copy the **Consumer Key** → `USPS_CLIENT_ID` and **Consumer Secret** → `USPS_CLIENT_SECRET`.
4. Watch for any notice about **tracking fees or quotas** on the new platform and tell me. USPS signaled that some tracking access may become paid.

---

## What "done" looks like

```
1Z…  →  ups
  carrier:   ups
  status:    in_transit  —  On the Way
  eta:       2026-12-04
  …
```

If something fails, paste me the CLI output. It includes the HTTP status and the first 600 characters of the error body, without any secrets. The response shapes in the adapters are written from the carriers' documentation and haven't been tested against live data yet, so expect one round of fixes once real responses come back.
