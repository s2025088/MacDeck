#!/bin/zsh
set -eu
label=local.macdeck.home
domain="gui/$(id -u)"
if /bin/launchctl print "$domain/$label" >/dev/null 2>&1; then
  /bin/launchctl bootout "$domain/$label"
fi
/bin/rm -f "$HOME/Library/LaunchAgents/$label.plist"
echo 'Mac Deck 서버와 자동 실행을 중지했습니다. 연결 기록은 이 맥에 남습니다.'
