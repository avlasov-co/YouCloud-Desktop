#!/bin/sh
# Runs the desktop app with a self-test script (desktop/selftest/<name>.js) in its main webview.
# The script reports through `selftest_done`; the app exits 0 when every check passed.
# Linux without a display gets Xvfb and a D-Bus session (single-instance needs one).
set -e
here="$(cd "$(dirname "$0")/.." && pwd)"
app="${YOUCLOUD_APP:-$here/src-tauri/target/debug/youcloud-desktop}"
[ -n "$YOUCLOUD_APP" ] || (cd "$here/src-tauri" && cargo build --quiet)
for name in "$@"; do
  profile="$(mktemp -d)"
  run="$app"
  if [ "$(uname -s)" = Linux ] && [ -z "$DISPLAY" ]; then run="dbus-run-session -- xvfb-run -a $app"; fi
  echo "selftest: $name"
  YOUCLOUD_PROFILE="$profile" YOUCLOUD_SELFTEST="$here/selftest/$name.js" timeout 120 $run
done
