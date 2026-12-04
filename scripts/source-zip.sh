#!/usr/bin/env bash
# Builds the source ZIP the build guide assumes: everything needed to compile on Windows, Linux and
# macOS, and nothing that belongs to a machine — no node_modules, no target/, no signed-in profiles.
#
#   ./scripts/source-zip.sh                 # writes ../youcloud-desktop-src-<version>.zip
#   ./scripts/source-zip.sh --out dist      # somewhere else
#   ./scripts/source-zip.sh --dirty         # include uncommitted work, marked in the name
#
# The archive holds one top-level folder, so extracting it gives a directory to open a terminal in.
# Committed files come from git; --dirty copies the working tree instead, so it also carries edits
# that have not been committed.
set -euo pipefail

# The header comment, which is the help: everything from line 2 to the first command.
usage() { awk 'NR>1 && /^set -euo/{exit} NR>1{print}' "$0"; }

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

out=".."
dirty=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --out) shift; out="${1:?--out needs a directory}"; shift ;;
    --dirty) dirty=1; shift ;;
    -h | --help) usage; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

command -v git >/dev/null || { echo "missing: git" >&2; exit 1; }
command -v zip >/dev/null || { echo "missing: zip" >&2; exit 1; }
version="$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' desktop/src-tauri/tauri.conf.json | head -1)"
name="youcloud-desktop-src-${version}"
[[ "$dirty" == 1 ]] && name="$name-dirty"
mkdir -p "$out"
archive="$(cd "$out" && pwd)/${name}.zip"
rm -f "$archive"

stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/$name"
cd "$stage/$name"

if [[ "$dirty" == 1 ]]; then
  # The working tree, tracked files only: build output and node_modules are not in the list either
  # way. A file deleted but not yet committed is skipped, and an untracked new file is picked up.
  { git -C "$root" ls-files -z; git -C "$root" ls-files -z --others --exclude-standard; } |
    sort -z -u | while IFS= read -r -d '' f; do
      [[ -f "$root/$f" ]] || continue
      mkdir -p "$(dirname "$f")" && cp -p "$root/$f" "$f"
    done
else
  if [[ -n "$(git -C "$root" status --porcelain)" ]]; then
    echo "the tree has uncommitted changes; commit them or re-run with --dirty" >&2
    exit 1
  fi
  git -C "$root" archive --format=tar HEAD | tar -x
fi

# From the parent, so every entry sits under one folder and extracting gives a directory to open.
cd "$stage"
zip -q -r -X "$archive" "$name"
echo "wrote $archive ($(du -h "$archive" | cut -f1), $(zipinfo -1 "$archive" | wc -l | tr -d ' ') entries)"
