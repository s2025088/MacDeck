#!/bin/zsh
set -eu
umask 077
cd "${0:A:h}"
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
root="$HOME/Library/Application Support/MacDeck"
label="local.macdeck.home"
plist="$HOME/Library/LaunchAgents/$label.plist"
domain="gui/$(id -u)"
if ! command -v node >/dev/null || ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)'; then
  echo 'Node.js 20 이상이 필요합니다.'
  exit 1
fi
[ -f node_modules/qrcode-generator/dist/qrcode.mjs ] || npm ci --ignore-scripts --no-fund --no-audit
if [[ ! -x build/MacDeck.app/Contents/MacOS/MacDeck ||
      native/DeckActions.swift -nt build/MacDeck.app/Contents/MacOS/MacDeck ||
      native/YouTube.swift -nt build/MacDeck.app/Contents/MacOS/MacDeck ||
      native/Info.plist -nt build/MacDeck.app/Contents/MacOS/MacDeck ]]; then
  /bin/sh scripts/build-helper.sh
fi
if [[ ! -x build/DeckControls || native/Controls.swift -nt build/DeckControls ||
      native/ControlService.swift -nt build/DeckControls || native/Recording.swift -nt build/DeckControls ||
      native/Favorites.swift -nt build/DeckControls || scripts/build-controls.sh -nt build/DeckControls ]]; then
  /bin/sh scripts/build-controls.sh
fi
node --test test/*.test.mjs
mkdir -p "$root" "$HOME/Library/LaunchAgents"
stage=$(mktemp -d "$root/update.XXXXXXXX")
trap '/bin/rm -rf "$stage"' EXIT
mkdir -p "$stage"/{runtime,build,node_modules}
# Keep the server independent of Documents/iCloud and any other project's runtime.
nodepath=$(node -p 'process.execPath')
/bin/cp -c "$nodepath" "$stage/runtime/node" 2>/dev/null || /bin/cp "$nodepath" "$stage/runtime/node"
/usr/bin/ditto --norsrc --noextattr build/MacDeck.app "$stage/build/MacDeck.app"
/bin/cp build/DeckControls "$stage/build/"
/usr/bin/codesign --verify --strict "$stage/build/DeckControls"
/usr/bin/codesign --verify --strict "$stage/build/MacDeck.app"
for folder in lib public node_modules/qrcode-generator; do
  /usr/bin/ditto --norsrc --noextattr "$folder" "$stage/$folder"
done
cp server.mjs package.json "$stage/"
"$stage/runtime/node" --check "$stage/server.mjs"
file="$stage/agent.plist"
/usr/bin/plutil -create xml1 "$file"
/usr/bin/plutil -insert Label -string "$label" "$file"
/usr/bin/plutil -insert ProgramArguments -array "$file"
/usr/bin/plutil -insert ProgramArguments.0 -string "$root/app/build/MacDeck.app/Contents/MacOS/MacDeck" "$file"
/usr/bin/plutil -insert ProgramArguments.1 -string serve "$file"
/usr/bin/plutil -insert WorkingDirectory -string "$root/app" "$file"
/usr/bin/plutil -insert AssociatedBundleIdentifiers -string local.macdeck.actions "$file"
/usr/bin/plutil -insert RunAtLoad -bool true "$file"
/usr/bin/plutil -insert KeepAlive -dictionary "$file"
/usr/bin/plutil -insert KeepAlive.SuccessfulExit -bool false "$file"
/usr/bin/plutil -insert ThrottleInterval -integer 15 "$file"
/usr/bin/plutil -insert StandardErrorPath -string "$root/server.log" "$file"
/usr/bin/plutil -lint "$file"
if launchctl print "$domain/$label" >/dev/null 2>&1; then
  launchctl bootout "$domain/$label"
  sleep 1
fi
previous="$root/previous-$$"
if [ -d "$root/app" ]; then mv "$root/app" "$previous"; fi
mv "$file" "$plist"
mv "$stage" "$root/app"
trap - EXIT
launchctl enable "$domain/$label"
launchctl bootstrap "$domain" "$plist"
for i in {1..25}; do
  if curl --noproxy '*' -fsS --max-time 2 http://127.0.0.1:4765/mac/info 2>/dev/null | node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>process.exit(/"ok":true/.test(s) ? 0:1))'; then
    if [[ -d "$previous" && -f "$previous/server.mjs" ]]; then /bin/rm -rf "$previous"; fi
    echo '설치 완료. Safari에서 http://127.0.0.1:4765 를 열면 QR과 PIN이 보입니다.'
    exit 0
  fi
  sleep 0.5
done
echo "실행 상태를 확인하세요. 기록 파일은 $root/server.log 입니다."
exit 1
