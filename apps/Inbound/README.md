# Inbound for Mac and iPhone

One SwiftUI project that builds a native app for both platforms from the same code. It signs in to your Inbound server with the same password as the web page, which it keeps in the Keychain.

## Run it

`Inbound.xcodeproj` is generated from `project.yml`. After adding or removing Swift files, run `xcodegen` in this folder to regenerate it.

The project is signed with Dave's paid Apple Developer team (639MP5DV3C), with automatic signing. Xcode must be signed in to that Apple account (Settings → Accounts).

- **Mac:** open the project in Xcode, choose the "My Mac" destination, and press Run.
- **iPhone:** plug in the phone (or pair it over Wi-Fi once), choose it as the destination, and press Run. With the paid team, builds keep working for a year. For everyday testing, use TestFlight (below).

From the command line:

```sh
xcodegen
xcodebuild -project Inbound.xcodeproj -scheme Inbound -destination 'platform=macOS' -derivedDataPath build/dd build
open build/dd/Build/Products/Debug/Inbound.app
```

Debug builds can sign in without typing, for testing against a local server:

```sh
open --env INBOUND_SERVER=http://localhost:8788 --env INBOUND_PASSWORD=<test password> build/dd/Build/Products/Debug/Inbound.app
```

## What's here

| File | What it does |
|---|---|
| `AppModel.swift` | Server connection, the active and archived lists, and every action |
| `APIClient.swift` | Basic-auth calls to the worker's `/api/*` endpoints |
| `Formatting.swift` | Day counts, status lines, place names and the progress fill, ported from the web UI |
| `Theme.swift` | Carrier tints for light and dark mode, the same colors as the web |
| `ListScreens.swift` | Packages (with an In/Out filter) and Archive (search, grouped by month) |
| `PackageDetail.swift` | Facts, items, tracking history, and actions |
| `EditForms.swift` | Add a package (with a live carrier check) and edit one |
| `RootView.swift` | Tabs, sign-in, and Settings (server keys status, forwarding address, developer mode) |
| `Amazon/` | Amazon sign-in sheet, the hidden page reader and its script (`AmazonWeb`), the text rules (`AmazonParse`, unit-tested in `InboundTests`), and the check runner (`AmazonChecker`) |
| `Push.swift` | Push notifications: device token → relay handle → server, plus the app delegate |
| `NotificationSettings.swift` | Settings → Notifications: which events, outgoing, combine, quiet hours, a test button |
| `DebugScreen.swift` | Developer mode's Debug tab: failing lookups and received emails with their parse results |

Tests: `xcodebuild -project Inbound.xcodeproj -scheme Inbound -destination 'platform=macOS' -derivedDataPath build/dd test`.

Amazon reading is built but hasn't seen real signed-in pages yet. With Developer mode on, the Debug tab's "Share last Amazon page" exports a page to tune `AmazonReader.script` against.

## TestFlight

`scripts/testflight.sh` archives a Release build and uploads it to App Store Connect
(app "Inbound Package Tracker", bundle `dev.linger.inbound`, team 639MP5DV3C). Builds go to the
internal group "Dave" automatically once Apple finishes processing (usually 5–20 minutes); no review.

- `scripts/testflight.sh` uploads an iPhone build; `scripts/testflight.sh mac` a Mac build.
- The build number is the UTC time (`YYYYMMDDHHMM`), so every upload is newer than the last.
- Archiving uses the App Store Connect API key at `~/.appstoreconnect/private_keys/AuthKey_L54YDT9VU7.p8`
  (App Manager role; never in the repo). Uploading signs with the Apple account signed in to Xcode,
  because only the Account Holder/Admin may use Apple's cloud distribution certificate.
- The icon is a placeholder: `icon.png` (iPhone, full-bleed 1024) and `mac-*.png` (Mac, rounded with
  Apple's margin, 16–1024). Replace both when there's a real one.
- On the phone: install TestFlight, sign in as dave@linger.com, and accept the invitation once. Turn on
  Automatic Updates for Inbound in TestFlight so new builds install by themselves. The Mac build installs
  through TestFlight for Mac the same way.
- TestFlight builds expire after 90 days; any new upload resets that.
