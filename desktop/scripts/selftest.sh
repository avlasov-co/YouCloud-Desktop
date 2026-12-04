#!/bin/sh
# Runs the desktop app with a self-test script (desktop/selftest/<name>.js) in its main webview.
# The script reports through `selftest_done`; the app exits 0 when every check passed.
# Linux without a display gets Xvfb and a D-Bus session (single-instance needs one).
# YOUCLOUD_APP points at a built binary (a release bundle) instead of a fresh debug build.
set -e
here="$(cd "$(dirname "$0")/.." && pwd)"
app="${YOUCLOUD_APP:-$here/src-tauri/target/debug/youcloud-desktop}"
[ -n "$YOUCLOUD_APP" ] || (cd "$here/src-tauri" && cargo build --quiet)
timeout="$here/scripts/timeout.sh"
for name in "$@"; do
  profile="$(mktemp -d)"
  run="$app"
  if [ "$(uname -s)" = Linux ] && [ -z "$DISPLAY" ]; then run="dbus-run-session -- xvfb-run -a $app"; fi
  # A script that starts with "// phases: N" runs N times on the same profile (a restart between).
  phases="$(sed -n '1s|^// phases: \([0-9]*\).*|\1|p' "$here/selftest/$name.js")"
  for phase in $(seq 1 "${phases:-1}"); do
    echo "selftest: $name (phase $phase)"
    YOUCLOUD_PROFILE="$profile" YOUCLOUD_SELFTEST="$here/selftest/$name.js" YOUCLOUD_SELFTEST_PHASE="$phase" YOUCLOUD_SELFTEST_FIXTURES=1 "$timeout" 120 $run
  done
done
