#!/bin/sh
# A second launch must focus the first window and exit, not open a second player.
set -e
here="$(cd "$(dirname "$0")/.." && pwd)"
app="${YOUCLOUD_APP:-$here/src-tauri/target/debug/youcloud-desktop}"
[ -n "$YOUCLOUD_APP" ] || (cd "$here/src-tauri" && cargo build --quiet)
if [ "$(uname -s)" = Linux ] && [ -z "$DISPLAY" ] && [ -z "$YC_INNER" ]; then
  exec env YC_INNER=1 dbus-run-session -- xvfb-run -a "$0"
fi
log="$(mktemp)"; profile="$(mktemp -d)"
YOUCLOUD_PROFILE="$profile" "$app" > "$log" 2>&1 &
first=$!
sleep 8
start=$(date +%s)
if ! YOUCLOUD_PROFILE="$profile" "$here/scripts/timeout.sh" 5 "$app" > /dev/null 2>&1; then
  echo "FAIL second instance did not exit 0 within 5 s"; kill $first 2>/dev/null; exit 1
fi
sleep 1
if ! kill -0 $first 2>/dev/null; then echo "FAIL first instance is gone"; exit 1; fi
if ! grep -q "second instance — focusing the first" "$log"; then echo "FAIL first instance was not told"; kill $first; exit 1; fi
kill $first
echo "PASS second instance exited after $(( $(date +%s) - start )) s and focused the first"
