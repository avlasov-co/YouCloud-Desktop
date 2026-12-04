#!/usr/bin/env bash
# YouCloud Desktop on this Mac: checks, sidecar, .app and .dmg, and an optional install.
#
#   ./scripts/build-macos.sh              # build the .app and .dmg
#   ./scripts/build-macos.sh --install    # then copy YouCloud.app into /Applications
#   ./scripts/build-macos.sh --open       # build and launch it
#   ./scripts/build-macos.sh --skip-tests # skip the test suites
#
# Needs Node 22.12+, Go 1.27+, stable Rust (rustup) and the Xcode command line tools
# (xcode-select --install). The build is signed ad hoc; a notarized build needs a Developer ID.
set -euo pipefail

# The header comment, which is the help: everything from line 2 to the first command.
usage() { awk 'NR>1 && /^set -euo/{exit} NR>1{print}' "$0"; }

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

install=0
open=0
skip_tests=0
for arg in "$@"; do
  case "$arg" in
    --install) install=1 ;;
    --open) open=1 ;;
    --skip-tests) skip_tests=1 ;;
    -h | --help) usage; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

need() { command -v "$1" >/dev/null || { echo "missing: $1 — $2" >&2; exit 1; }; }
need node 'Node 22.12 or newer: https://nodejs.org/en/download'
need go 'Go 1.27 or newer: https://go.dev/dl/'
need cargo 'stable Rust: https://rustup.rs/'
need clang 'Xcode command line tools: xcode-select --install'

npm ci --prefix web
npm ci --prefix desktop

if [[ "$skip_tests" == 0 ]]; then
  npm --prefix web run check
  npm --prefix web run test:regressions
  npm --prefix web run test:eq
  npm --prefix web run test:sound
  (cd web/helper && go test ./...)
  # The Rust tests read the built frontend, so it has to exist first (as in the CI workflow).
  npm --prefix web run build
  (cd desktop/src-tauri && cargo test --locked)
  desktop/spike/run.sh || echo "spike reported problems (see above)" >&2
fi

node desktop/scripts/build-sidecars.mjs

# Stripping is left off: a toolchain affected by the macOS Mach-O alignment issue produces a binary
# that will not load. APPLE_SIGNING_IDENTITY=- signs ad hoc so the hardened runtime is enabled.
export CI=true APPLE_SIGNING_IDENTITY=-
export CARGO_PROFILE_RELEASE_STRIP=none CARGO_PROFILE_RELEASE_BUILD_OVERRIDE_STRIP=none
npm --prefix desktop run build -- --bundles app,dmg

bundle="desktop/src-tauri/target/release/bundle"
echo
echo "built:"
echo "  $bundle/macos/YouCloud.app"
find "$bundle/dmg" -name '*.dmg' -print | sed 's/^/  /'

if [[ "$install" == 1 ]]; then
  rm -rf /Applications/YouCloud.app
  cp -R "$bundle/macos/YouCloud.app" /Applications/
  codesign -v --deep --strict /Applications/YouCloud.app
  echo "installed /Applications/YouCloud.app"
fi
[[ "$open" == 1 ]] && open "$bundle/macos/YouCloud.app"
exit 0
