#!/bin/sh
# Closing the main window quits the app, even with a hidden service window open.
set -e
here="$(cd "$(dirname "$0")/.." && pwd)"
app="${YOUCLOUD_APP:-$here/src-tauri/target/debug/youcloud-desktop}"
[ -n "$YOUCLOUD_APP" ] || (cd "$here/src-tauri" && cargo build --quiet)
run="$app"
if [ "$(uname -s)" = Linux ] && [ -z "$DISPLAY" ]; then run="dbus-run-session -- xvfb-run -a $app"; fi
profile="$(mktemp -d)"
start=$(date +%s)
# The self-test never reports done: the app has to end by itself; 60 s means it lingered.
if YOUCLOUD_PROFILE="$profile" YOUCLOUD_SELFTEST="$here/selftest/close.js" YOUCLOUD_SELFTEST_FIXTURES=1 "$here/scripts/timeout.sh" 60 $run >/dev/null 2>&1; then
  echo "PASS app quit $(( $(date +%s) - start )) s after start, main window closed with a hidden window open"
else
  code=$?
  echo "FAIL app did not quit when its main window closed (exit $code after $(( $(date +%s) - start )) s)"; exit 1
fi
