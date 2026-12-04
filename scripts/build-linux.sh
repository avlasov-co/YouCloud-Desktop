#!/usr/bin/env bash
# YouCloud Desktop on Linux: system dependencies, checks, sidecar and installers in one go.
#
#   ./scripts/build-linux.sh                 # .deb for this machine's CPU
#   ./scripts/build-linux.sh --bundles deb,rpm
#   ./scripts/build-linux.sh --target aarch64-unknown-linux-gnu
#   ./scripts/build-linux.sh --install       # then apt install the built .deb
#   ./scripts/build-linux.sh --system-deps   # let this script run the apt line too
#
# Needs Node 22.12+, Go 1.27+, stable Rust (rustup) and the WebKitGTK 4.1 development headers.
# Build on the oldest distribution you intend to support: a .deb is only as forward-compatible as
# the glibc and WebKitGTK it was linked against.
set -euo pipefail

# The header comment, which is the help: everything from line 2 to the first command.
usage() { awk 'NR>1 && /^set -euo/{exit} NR>1{print}' "$0"; }

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

target=""
bundles="deb"
install=0
system_deps=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --target) target="$2"; shift 2 ;;
    --bundles) bundles="$2"; shift 2 ;;
    --install) install=1; shift ;;
    --system-deps) system_deps=1; shift ;;
    -h | --help) usage; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

if [[ -z "$target" ]]; then
  case "$(uname -m)" in
    x86_64) target=x86_64-unknown-linux-gnu ;;
    aarch64 | arm64) target=aarch64-unknown-linux-gnu ;;
    *) echo "unrecognised CPU $(uname -m); use --target with a Rust triple" >&2; exit 1 ;;
  esac
fi

need() { command -v "$1" >/dev/null || { echo "missing: $1 — $2" >&2; exit 1; }; }
need node 'Node 22.12 or newer: https://nodejs.org/en/download'
need go 'Go 1.27 or newer: https://go.dev/dl/'
need cargo 'stable Rust: https://rustup.rs/'

# apt aborts on a single unknown package name, so each one is checked first: librsvg2-dev and the
# ayatana indicator have changed names between releases, and gstreamer1-libav is not in every
# archive (on Fedora the equivalents are webkit2gtk4.1, librsvg2-devel and gstreamer1-libav).
deps=(build-essential pkg-config curl wget file libssl-dev libxdo-dev
  libwebkit2gtk-4.1-dev librsvg2-dev libayatana-appindicator3-dev
  gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-libav)
missing=()
for p in "${deps[@]}"; do
  dpkg-query -W -f='${Status}' "$p" 2>/dev/null | grep -q 'install ok installed' || missing+=("$p")
done
if [[ ${#missing[@]} -gt 0 ]]; then
  echo "missing system packages: ${missing[*]}" >&2
  if [[ "$system_deps" == 1 ]]; then
    sudo apt-get update && sudo apt-get install -y "${missing[@]}"
  else
    echo "  sudo apt-get update && sudo apt-get install -y ${missing[*]}" >&2
    echo "  (or re-run with --system-deps to have this script do it)" >&2
    exit 1
  fi
fi

rustup target add "$target"

# Cross-compiling the webview is a different job from compiling the app: WebKitGTK has to be the
# one for the target architecture, so a native build is what this script is for.
host="$(uname -m)"
case "$target" in
  aarch64-*) [[ "$host" == aarch64 || "$host" == arm64 ]] || echo "note: building for aarch64 on $host — WebKitGTK and a C linker for that architecture are needed" >&2 ;;
  x86_64-*) [[ "$host" == x86_64 ]] || echo "note: building for x86_64 on $host — WebKitGTK and a C linker for that architecture are needed" >&2 ;;
esac

npm ci --prefix web
npm ci --prefix desktop

# The checks the release depends on, before spending minutes on a release compile.
npm --prefix web run check
npm --prefix web run test:regressions
(cd web/helper && go test ./...)
# The Rust tests read the built frontend, so it has to exist first (as in the CI workflow).
npm --prefix web run build
(cd desktop/src-tauri && cargo test --locked)

# What this machine's webview can actually play, measured rather than assumed.
if command -v ffmpeg >/dev/null; then
  desktop/spike/run.sh || echo "spike reported problems (see above)" >&2
else
  echo "skipping the webview spike: it makes fixtures with ffmpeg (apt install ffmpeg)" >&2
fi

# Same order as the desktop CI workflow: the sidecar for the target triple first, then the bundle.
cd desktop
node scripts/build-sidecars.mjs --target "$target"
CI=true npx tauri build --config src-tauri/tauri.bundle.json --target "$target" --bundles "$bundles"
cd "$root"

out="desktop/src-tauri/target/$target/release/bundle"
echo
echo "installers in $out:"
find "$out" \( -name '*.deb' -o -name '*.rpm' \) -print | sort

if [[ "$install" == 1 ]]; then
  deb="$(find "$out/deb" -name '*.deb' | head -1)"
  sudo apt install -y "./$deb"
  echo "installed $deb — open YouCloud from the applications menu"
fi
