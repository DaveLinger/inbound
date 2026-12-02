# Inbound for Mac and iPhone

One SwiftUI project that builds a native app for both platforms from the same code. It signs in to your Inbound server with the same password as the web page, which it keeps in the Keychain.

## Run it

`Inbound.xcodeproj` is generated from `project.yml`. After adding or removing Swift files, run `xcodegen` in this folder to regenerate it.

- **Mac:** open the project in Xcode, choose the "My Mac" destination, and press Run. No Apple account is needed; the app is signed to run on this Mac only.
- **iPhone:** in Xcode, open Signing & Capabilities, set Team to your free Apple ID's "Personal Team", plug in the phone, and press Run. Apps signed with a free account stop launching after 7 days, so run it from Xcode again each week.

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
- The icon (`Assets.xcassets/AppIcon.appiconset/icon.png`) is a placeholder.
