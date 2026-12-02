#!/bin/zsh
# Builds Inbound and uploads it to TestFlight (internal testing, no review).
#   scripts/testflight.sh          iPhone build
#   scripts/testflight.sh mac      Mac build
# Archive signs with the App Store Connect API key at ~/.appstoreconnect/private_keys/AuthKey_$ASC_KEY_ID.p8
# (never in the repo). The upload signs with the Apple account signed in to Xcode: an App Manager
# key can't use Apple's cloud distribution certificate, the Account Holder can.
# Each run gets a fresh build number (UTC timestamp).
set -euo pipefail
cd "${0:A:h}/.."

ASC_KEY_ID=${ASC_KEY_ID:-L54YDT9VU7}
ASC_ISSUER_ID=${ASC_ISSUER_ID:-32405622-ef2f-4fb5-a934-a6d4a6049586}
KEY=~/.appstoreconnect/private_keys/AuthKey_$ASC_KEY_ID.p8
AUTH=(-allowProvisioningUpdates -authenticationKeyPath "$KEY" -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID")

case "${1:-ios}" in
  mac) DEST="generic/platform=macOS"; NAME=mac ;;
  *)   DEST="generic/platform=iOS";   NAME=ios ;;
esac
BUILD=$(date -u +%Y%m%d%H%M)
ARCHIVE=build/archives/Inbound-$NAME-$BUILD.xcarchive

xcodegen --quiet
xcodebuild archive -project Inbound.xcodeproj -scheme Inbound -configuration Release \
  -destination "$DEST" -archivePath "$ARCHIVE" CURRENT_PROJECT_VERSION="$BUILD" "${AUTH[@]}" -quiet
xcodebuild -exportArchive -archivePath "$ARCHIVE" -exportOptionsPlist scripts/ExportOptions.plist \
  -exportPath build/export/$NAME-$BUILD -allowProvisioningUpdates
echo "Uploaded $NAME build $BUILD. TestFlight shows it once Apple finishes processing (usually 5-20 min)."
