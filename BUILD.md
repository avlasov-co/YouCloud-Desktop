# Build YouCloud Desktop 0.1.0

Extract the source ZIP and open a terminal in the folder containing `desktop/` and `web/`. Build on the operating system where you plan to use the installer. The commands compile the frontend, bundle the Go helper, and use the included YouCloud icons for the app and launcher. The first build downloads dependencies.

Install [Node.js 22.x (22.12 or newer)](https://nodejs.org/en/download/archive/v22), [Go 1.27 or newer](https://go.dev/dl/), and [stable Rust via rustup](https://rustup.rs/). Verify the terminal can find the tools.

```text
node --version
npm --version
go version
rustc --version
cargo --version
```

## One command per platform

`scripts/` holds a script per platform that does the checks, the sidecar and the installer in one go, and says what is missing instead of failing halfway through. Run them from the source folder.

```bash
./scripts/build-macos.sh --install                   # .app and .dmg, then copy to /Applications
./scripts/build-linux.sh --system-deps --install     # apt dependencies, .deb, then install it
```

```powershell
.\scripts\build-windows.ps1 -Install                 # checks, sidecar, NSIS installer, then install it
```

Each takes `--help` (PowerShell: read the comment at the top of the file), and each can skip the test suites so a rebuild is quick. The sections below spell out the same steps one at a time, which is what to follow when a script is not available or a single step has to be done separately.

To hand the source to someone else, `./scripts/source-zip.sh` writes the source ZIP described above from what git has committed (`--dirty` includes uncommitted work).

## Windows x64

Install [Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) with **Desktop development with C++** and a Windows SDK. Install the [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) if Windows does not already have it. Use x64 Node.js and the Rust MSVC toolchain. Run in PowerShell from the source folder.

```powershell
rustup target add x86_64-pc-windows-msvc
npm ci --prefix web
npm ci --prefix desktop
$env:CI = 'true'
npm --prefix desktop run build -- --target x86_64-pc-windows-msvc --bundles nsis
Get-ChildItem 'desktop/src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/*-setup.exe'
```

Run the displayed `*-setup.exe`, then open **YouCloud** from the Start menu. The installer uses the included `.ico` and installs for the current Windows user. Signing the installer for public distribution requires a separate Windows signing setup.

## Ubuntu or Debian Linux

Use a machine with the intended CPU architecture. These commands target Ubuntu 24.04 or a Debian-based distribution with WebKitGTK 4.1 and the listed GStreamer packages. Build against the oldest distribution you intend to support.

```bash
sudo apt update
sudo apt install -y build-essential pkg-config curl wget file libssl-dev libxdo-dev \
  libwebkit2gtk-4.1-dev librsvg2-dev libayatana-appindicator3-dev \
  gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-libav

npm ci --prefix web
npm ci --prefix desktop

# On ARM64, change this to aarch64-unknown-linux-gnu.
youcloud_target=x86_64-unknown-linux-gnu
rustup target add "$youcloud_target"
CI=true npm --prefix desktop run build -- --target "$youcloud_target" --bundles deb

sudo apt install ./desktop/src-tauri/target/"$youcloud_target"/release/bundle/deb/*.deb
```

Open **YouCloud** from the applications menu. The `.deb` installs the desktop entry and icon. The [desktop CI workflow](.github/workflows/build-desktop.yml) also defines an RPM build using `--bundles deb,rpm`.

## macOS

Install Xcode or Xcode Command Line Tools with `xcode-select --install`. Use native Node.js, Go, and Rust for your Mac’s architecture. Run from the source folder.

```bash
npm ci --prefix web
npm ci --prefix desktop
CI=true APPLE_SIGNING_IDENTITY=- \
  CARGO_PROFILE_RELEASE_STRIP=none CARGO_PROFILE_RELEASE_BUILD_OVERRIDE_STRIP=none \
  npm --prefix desktop run build -- --bundles app,dmg
```

Open the DMG in `desktop/src-tauri/target/release/bundle/dmg/` and drag **YouCloud** into **Applications**. The app bundle is also in `desktop/src-tauri/target/release/bundle/macos/`. The command produces a locally signed build with the included `.icns`. Distribution as a notarized app requires an Apple Developer ID and notarization credentials. The Cargo settings keep stripping disabled for toolchains affected by the [macOS Mach-O alignment issue](https://github.com/rust-lang/rust/issues/157750).

## Connect and check the services

Open **Settings → Services** and sign in to each provider with your own account. The source ZIP contains no signed-in profiles or personal service credentials. For local audio, open **Settings → My files** and add a folder. A local WAV or MP3 is the quickest way to check the app’s audio output before testing network services.

| Source | What you can use in this build |
| --- | --- |
| Local music | Add folders, browse their files, and play supported formats. |
| SoundCloud | Sign in, open a track, and play the audio or preview SoundCloud makes available to your account. Availability depends on the track, region, and entitlement. |
| YouTube Music | Sign in and try a track your account can play. The packaged helper can fetch its playback dependencies on first use, which requires network access. The service can restrict individual tracks or sessions. Tracks start as fast as the other services: the fast routes are asked at the same time as the helper, and the first answer is taken. |
| Yandex Music | Sign in and play tracks available to your account and region. |
| Spotify | Sign in to browse the catalog and library. Spotify Premium accounts play Spotify's own audio inside the app, with no separate player and no second window. Free accounts keep the previous route: the same recording matched in YouTube Music, Yandex Music or SoundCloud. See **Spotify audio inside the app** below. |
| Apple Music | Sign in to browse the catalog and library. Apple Music playback, including lossless playback on Windows and Linux, remains unavailable in this build. See [Apple Music lossless on Windows and Linux](docs/superpowers/plans/2026-12-03-apple-music-lossless.md) for what is reachable and what FairPlay blocks. |

### Spotify audio inside the app

Spotify's web player audio is Widevine, and the old key-fetch endpoints answer 404 (`desktop/spike/spotify-wire.mjs` records Spotify's own answers). The protocol that still serves plain audio is the legacy access point, which the bundled librespot client speaks, and it accepts the token this app already mints from the listener's own `sp_dc`. Nothing else has to be installed or configured: sign in to Spotify in **Settings → Services** and play.

Two guards are built in:

- **Free accounts are never connected to an access point.** Spotify refuses the legacy protocol to them, and the client library reacts by ending the process, which would take the app with it. The tier is read from Spotify's own account record first, and the access point is contacted only when it reports a streaming subscription. Free accounts therefore keep the matched-audio route.
- **Decryption never blocks the webview.** A track is fetched and decrypted on a worker thread and cached, so a seek or a replay is a byte range into a local file.

Set `YOUCLOUD_SP_NATIVE=0` in the environment to switch the built-in client off and force the matched-audio route for every account. The player badge shows which source is actually playing.

Stream quality, Free account restrictions and ads still need a live account test on each platform. Distribution of this route also depends on Spotify's terms for a multi-service app.

### Spicetify extensions

The desktop app can load extensions written for [Spicetify](https://spicetify.app), the Spotify
client mod, from **Settings → Spicetify extensions**. The marketplace is GitHub itself: the app
searches repositories carrying the `spicetify-extension` topic and reads each `manifest.json`, the
same index Spicetify's own marketplace uses, so any repository tagged that way appears without this
app knowing about it. Installing fetches only the files the manifest names (`main`, `usercss`,
`include`), from `api.github.com` and `raw.githubusercontent.com` and nowhere else, with redirects
refused so an allowlisted host cannot hand off to one that is not.

What runs is a real subset of the Spicetify API over this app's own player
(`web/src/lib/spicetify.ts`): playback state and controls, track metadata, the ticker,
notifications, stylesheets, and Web API calls through the app's relay. An extension that reacts to
the track, drives playback, or restyles the page will work. An extension that reaches into
Spotify's DOM, its right-hand panel, or its React components cannot — this is a different program
with a different interface — so those are detected at load and named in Settings rather than loaded
and left silently dead. `Spicetify.CosmosAsync` is Spotify-internal and says so instead of
returning an empty object.

Extensions are third-party code running with this app's privileges. Nothing is fetched or run
unless the listener asked for that extension by name, the folder is scanned rather than watched,
and each extension can be switched off or removed from the card. The folder is
`extensions` beside the app's other configuration; `disabled.json` there records what was switched
off. Set `localStorage['yc.ext.off']` to a comma-separated list of folder names to keep specific
extensions from running without removing them.

## Build checks and source layout

After installing dependencies, run the web checks from the same source folder. The Rust tests need the built frontend. On Linux and macOS, the included self-tests can also exercise the compiled app with local fixtures.

```bash
npm --prefix web run check
npm --prefix web run test:regressions
(cd desktop/src-tauri && cargo test --locked)
(cd web/helper && go test ./...)
```

- `desktop/src-tauri/` contains the Rust host, app icons, Cargo lockfile, and installer configuration.
- `web/` contains the frontend, npm lockfile, and `web/helper/` contains the Go sidecar.
- `desktop/scripts/build-sidecars.mjs` builds the platform-specific Go helper. The installer command calls it automatically for the host platform.
- `desktop/selftest/` contains app smoke tests. Provider fixture tests check the integration code and require separate live-account checks to confirm playback in a recipient’s region.
- [Desktop implementation notes](desktop/README.md) · [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) · [Windows packaging](https://v2.tauri.app/distribute/windows-installer/) · [Debian packaging](https://v2.tauri.app/distribute/debian/)
