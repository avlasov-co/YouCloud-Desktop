#!/bin/sh
# `timeout.sh <seconds> <command...>` for platforms without coreutils: macOS ships no `timeout`,
# and the `timeout.exe` Git-Bash finds on Windows waits for a keystroke instead of a command.
# Uses the real `timeout`, then `gtimeout` from coreutils, and otherwise supervises the process
# itself, exiting 124 like coreutils does when the limit is reached. The supervision runs with
# stderr moved aside so the shell's own "Terminated" note about the killed child stays out of the
# test output; the command keeps the real stderr through descriptor 3.
set -u
if [ $# -lt 2 ]; then echo "usage: timeout.sh <seconds> <command...>" >&2; exit 2; fi
secs=$1
shift
command -v timeout >/dev/null 2>&1 && exec timeout "$secs" "$@"
command -v gtimeout >/dev/null 2>&1 && exec gtimeout "$secs" "$@"

dir=$(mktemp -d)
exec 3>&2
{
  "$@" 2>&3 &
  pid=$!
  (
    i=0
    while [ "$i" -lt "$secs" ] && kill -0 "$pid" 2>/dev/null; do sleep 1; i=$((i + 1)); done
    if kill -0 "$pid" 2>/dev/null; then
      : >"$dir/fired"
      kill -TERM "$pid" 2>/dev/null
      sleep 5
      kill -KILL "$pid" 2>/dev/null
    fi
  ) &
  watch=$!
  wait "$pid"
  status=$?
  kill "$watch" 2>/dev/null
  wait "$watch" 2>/dev/null
  [ -f "$dir/fired" ] && status=124
  printf '%s' "$status" >"$dir/status"
} 2>/dev/null
status=$(cat "$dir/status")
rm -rf "$dir"
exit "$status"
