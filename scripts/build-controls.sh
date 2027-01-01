#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
mkdir -p build
stage=$(/usr/bin/mktemp -d "${TMPDIR:-/tmp}/MacDeck-controls.XXXXXXXX")
trap '/bin/rm -rf "$stage"' EXIT
/usr/bin/xcrun swiftc -O -parse-as-library -target "$(/usr/bin/uname -m)-apple-macosx13.0" \
    native/ControlService.swift native/Controls.swift native/Favorites.swift native/Recording.swift -o "$stage/DeckControls"
/usr/bin/codesign --force --sign - "$stage/DeckControls"
/bin/cp "$stage/DeckControls" build/DeckControls
/usr/bin/codesign --verify --strict build/DeckControls
