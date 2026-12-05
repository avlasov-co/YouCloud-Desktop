#!/usr/bin/env bash
# The app's whole process tree, in MB, the way a listener feels it.
#
# A page cannot read its own webview's memory, and the number a tester reports (up to 900 MB) is
# the sum of the app, its web content, its GPU and its networking processes. This adds them up with
# `footprint`, which is what Activity Monitor's Memory column is built from, and prints the biggest
# category of the web content process — the graphics memory the compositor holds for blurred glass
# and for the drifting backdrop shapes, which is where the hundreds of megabytes go.
#
#   ./desktop/scripts/memory-check.sh            one reading
#   ./desktop/scripts/memory-check.sh --watch 10 read every 10s until stopped
#   LIMIT=300 ./desktop/scripts/memory-check.sh  fail (exit 1) over 300 MB
set -euo pipefail

APP="${APP:-YouCloud}"
LIMIT="${LIMIT:-0}"

pids() {
  {
    pgrep -f "/Applications/${APP}.app/Contents/MacOS/" 2>/dev/null || true
    pgrep -x "com.apple.WebKit.WebContent" 2>/dev/null || true
    pgrep -x "com.apple.WebKit.GPU" 2>/dev/null || true
    pgrep -x "com.apple.WebKit.Networking" 2>/dev/null || true
  } | sort -un
}

# footprint prints a line per category and a TOTAL; the web content process is the one worth a table.
read_one() {
  local pid="$1"
  local name
  name=$(ps -o comm= -p "$pid" 2>/dev/null | sed 's|.*/||')
  local out
  out=$(footprint -p "$pid" 2>/dev/null) || return 0
  local total
  total=$(printf '%s\n' "$out" | awk '/^[ ]*[0-9]+ (B|KB|MB|GB)[ ]/ && /TOTAL/ {print $1, $2; exit}')
  [ -z "$total" ] && total=$(printf '%s\n' "$out" | awk '/TOTAL/ {print $1, $2; exit}')
  printf '%-34s %s\n' "$name" "${total:-?}"
  if [ "$name" = "com.apple.WebKit.WebContent" ]; then
    printf '%s\n' "$out" | awk '/^[ ]*[0-9.]+ (MB|GB)[ ]/ && NF>=2 {print "    " $0}' | head -4
  fi
}

total_mb() {
  local sum=0
  for pid in $(pids); do
    local t
    t=$(footprint -p "$pid" 2>/dev/null | awk '/TOTAL/ {print $1, $2; exit}') || true
    [ -z "$t" ] && continue
    local n unit
    read -r n unit <<<"$t"
    case "$unit" in
      GB) sum=$((sum + n * 1024)) ;;
      MB) sum=$((sum + n)) ;;
      KB) sum=$((sum + n / 1024)) ;;
      *) sum=$((sum + 1)) ;;
    esac
  done
  echo "$sum"
}

rounds=${1:-1}
if [ "$rounds" = "--watch" ]; then rounds=999999; fi

for ((i = 1; i <= rounds; i++)); do
  echo "=== ${APP} $(date +%H:%M:%S) ==="
  for pid in $(pids); do read_one "$pid"; done
  total=$(total_mb)
  echo "TOTAL ${total} MB"
  if [ "$LIMIT" -gt 0 ] && [ "$total" -gt "$LIMIT" ]; then
    echo "OVER LIMIT: ${total} MB > ${LIMIT} MB"
    exit 1
  fi
  # `&& sleep` as the last command of the loop would make the script exit 1 on a single reading,
  # which a caller reading `$?` would take for "over the limit".
  if [ "$rounds" = "999999" ]; then sleep "${2:-10}"; fi
done
