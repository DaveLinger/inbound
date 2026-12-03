# Inbound push relay

A tiny Worker at `push.linger.dev` that holds Inbound's APNs key. Every self-hosted Inbound server
sends notifications through it, so nobody running their own server needs an Apple Developer account.

```mermaid
flowchart LR
    A["📱 Inbound app"] -- "device token" --> R["📡 Relay<br/><small>push.linger.dev</small>"]
    R -- "handle (token, sealed)" --> A
    A -- "handle + choices" --> S["⚙️ Your Inbound server"]
    S -- "handle + message" --> R
    R -- "token + message" --> APNs["🍎 APNs"] --> A
```

- **`POST /v1/register` `{ token, sandbox }` → `{ handle }`.** The app trades its device token for a
  handle: the token encrypted with `HANDLE_KEY` (AES-GCM). Servers only ever see handles, so they can
  reach the devices that signed in to them and nothing else.
- **`POST /v1/send` `{ handle, title, body, threadId?, collapseId?, data? }`.** A server sends one
  notification. `410 { gone: true }` means the app was deleted or notifications were turned off;
  the server forgets that device.
- **`POST /v1/send` `{ handle, background: true, data? }`.** A silent push: nothing is shown, and the
  app gets a few seconds in the background. Inbound servers use it to wake the iPhone when a carrier
  page is due to be read. Apple drops these if they come too often, so servers send at most one
  every 30 minutes.
- Nothing is stored. At most 30 notifications a minute per device.

## Running it

Deploy from the repo root:

```sh
npx wrangler deploy -c relay/wrangler.jsonc
npx wrangler secret put APNS_KEY -c relay/wrangler.jsonc < ~/.inbound/AuthKey_UNSD69S528.p8
openssl rand -base64 32 | tr -d '\n' | npx wrangler secret put HANDLE_KEY -c relay/wrangler.jsonc
```

- The key is "Inbound Relay" (Key ID `UNSD69S528`, team `639MP5DV3C`, sandbox and production, all
  topics). Its `.p8` lives at `~/.inbound/` on Dave's Mac, never in the repo.
- Changing `HANDLE_KEY` invalidates every handle; apps register again on their next launch.
- Debug builds get sandbox tokens and TestFlight/App Store builds production ones; the handle
  remembers which.

A server uses `https://push.linger.dev` unless its `RELAY_URL` variable says otherwise. Someone who
publishes their own build of the app (their own bundle ID and key) runs their own copy of this relay.
