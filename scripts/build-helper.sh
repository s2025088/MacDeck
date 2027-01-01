#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
# Sign outside iCloud Documents, which can add Finder metadata during the build.
stage=$(/usr/bin/mktemp -d "${TMPDIR:-/tmp}/MacDeck-build.XXXXXXXX")
trap '/bin/rm -rf "$stage"' EXIT
app="$stage/MacDeck.app"
mkdir -p "$app/Contents/MacOS"
/usr/bin/plutil -lint native/Info.plist
/bin/cp native/Info.plist "$app/Contents/Info.plist"
/usr/bin/xcrun swiftc -O -parse-as-library -target "$(/usr/bin/uname -m)-apple-macosx13.0" \
    native/DeckActions.swift native/YouTube.swift -o "$app/Contents/MacOS/MacDeck"
/usr/bin/codesign --force --sign - "$app"
/usr/bin/codesign --verify --strict "$app"
/usr/bin/ditto --norsrc --noextattr "$app" build/MacDeck.app
/usr/bin/codesign --verify build/MacDeck.app
