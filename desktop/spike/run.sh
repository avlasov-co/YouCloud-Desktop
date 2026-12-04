#!/bin/sh
# Runs the spike and fails when a check the design depends on fails.
# Gating: loopback, Range answered, the formats the site uses, HLS by either route, cookies, frame
# scripts, and the wave (captureStream OR createMediaElementSource).
#
# HLS is gated as a route, not as a library: the site plays a playlist natively where the webview can
# (WKWebView does, and has no MSE for hls.js to use) and through hls.js where it cannot (WebKitGTK
# answers nothing for canPlayType). Requiring hls.js by name would fail macOS for something that
# works there, the same way requiring captureStream would.
#
# cookies is gated only where the app uses Tauri's cookies_for_url. On macOS it does not: cookies.rs
# reads WKWebView's own cookie store through objc2 instead, because cookies_for_url answers nothing
# there. Failing that check on macOS is the spike confirming a workaround the app already has, so it
# is reported and not gated.
set -e
cd "$(dirname "$0")"
[ -f fixtures/tone.mp3 ] || ./make-fixtures.sh
[ -f dist/hls.min.js ] || cp ../../web/node_modules/hls.js/dist/hls.min.js dist/
cargo build --quiet
out="${SPIKE_OUT:-results-$(uname -s | tr A-Z a-z).json}"
run="./target/debug/youcloud-spike"
if [ "$(uname -s)" = Linux ] && [ -z "$DISPLAY" ]; then run="xvfb-run -a $run"; fi
SPIKE_CHUNK_MS="${SPIKE_CHUNK_MS:-16}" SPIKE_OUT="$out" $run
node -e '
const r = require(process.argv[1]); const c = r.checks
const macos = process.platform === "darwin"
const gate = ["loopback-from-app-origin","seek","mp3","m4a","init-script-subframe", ...(macos ? [] : ["cookies"])]
const bad = gate.filter((k) => !c[k]?.pass)
if (macos && !c["cookies"]?.pass) console.log("NOTE cookies — cookies_for_url finds nothing on macOS; the app reads the WKWebView store instead (src/cookies.rs), so this is expected here")
if (!c["capture-stream"]?.pass && !c["media-element-source"]?.pass) bad.push("wave (capture-stream and media-element-source)")
for (const kind of ["mp3", "aac"]) if (!c[`hls-native`]?.pass && !c[`hls-js-${kind}`]?.pass) bad.push(`hls ${kind} (native and hls.js)`)
for (const [k, v] of Object.entries(c)) console.log(`${v.pass ? "PASS" : "FAIL"} ${k} — ${v.detail}`)
if (bad.length) { console.error("gating checks failed: " + bad.join(", ")); process.exit(1) }
' "$PWD/$out"
