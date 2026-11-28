#!/bin/sh
# Runs the spike and fails when a check the design depends on fails.
# Gating: loopback, Range answered, the formats and HLS path the site uses, cookies, frame scripts,
# and the wave (captureStream OR createMediaElementSource). Informational: hls-native, capture-stream.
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
const gate = ["loopback-from-app-origin","seek","mp3","m4a","hls-js-mp3","hls-js-aac","cookies","init-script-subframe"]
const bad = gate.filter((k) => !c[k]?.pass)
if (!c["capture-stream"]?.pass && !c["media-element-source"]?.pass) bad.push("wave (capture-stream and media-element-source)")
for (const [k, v] of Object.entries(c)) console.log(`${v.pass ? "PASS" : "FAIL"} ${k} — ${v.detail}`)
if (bad.length) { console.error("gating checks failed: " + bad.join(", ")); process.exit(1) }
' "$PWD/$out"
