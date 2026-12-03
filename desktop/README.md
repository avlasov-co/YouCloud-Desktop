# YouCloud Desktop

The YouCloud site (`web/`) in the system webview, with a Rust host in place of the Cloudflare
Worker, the browser extension and the extension half of the helper. Plan:
`docs/superpowers/plans/2026-11-28-desktop-port.md`; what each webview can do:
`docs/desktop/webview-matrix.md`.

## How it's put together

- **The site** is `web/dist/client`, served by Tauri at `tauri://localhost` (Windows:
  `https://tauri.localhost`). It routes by `#hash`.
- **The bridge** (`src/bridge.js` + `src-tauri/src/bridge.rs`) answers the site the way the
  extension and Masaki do (`yc:'page'` ↔ `yc:'ext'` window messages), as host `desktop`.
- **The loopback** (`src-tauri/src/loopback.rs`) is the app's own `/x/` on `127.0.0.1` with a
  per-launch token: streaming, Range, CORS for the app origin. All media goes through it.
  Its rules are the Worker's (`web/worker/services.json`), checked against the same cases
  (`web/worker/proxy-cases.json`).
- **Sign-ins** (`src-tauri/src/logins.rs`, `src/capture.js`) poll the cookie store and note the
  tokens a service's own page sends its API; Spotify's token stays in Rust behind a handle.
- **SoundCloud writes** (`src-tauri/src/sc_writes.rs`) go from a hidden soundcloud.com page, where
  its captcha is passed.
- **yt-dlp and Discord** come from the Go helper (`web/helper`) as a sidecar (`--serve`).

## Spotify playback

The default **Spotify app** output opens the exact selected track in Spotify. On macOS, YouCloud requests playback through Spotify’s installed AppleScript interface when system Automation permission is available. If playback cannot be confirmed there, or on Windows and Linux, YouCloud opens the track through the operating system. If no Spotify handler is available, the same track opens in the Spotify web player. Use the Spotify player’s own controls with this output.

Select **Spotify Soloist** in **Settings → Library → Spotify audio** for YouCloud’s in-app Spotify playback controls.

YouCloud Desktop passes the Spotify track URI to Spotify Soloist and follows its playback state. Spotify plays through the local audio device and applies the listener’s account entitlements. Spotify catalog sign-in in YouCloud and pairing the playback device in Spotify Connect are separate steps.

1. Get [Spotify Soloist](https://developer.spotify.com/documentation/soloist) from Spotify. Put the executable on your PATH. On macOS and Linux, YouCloud also checks `~/.local/bin`.
2. Generate your own Soloist API key with an eligible Spotify Premium account. In YouCloud, open **Settings → Library → Spotify audio**, enter the key and select **Save and start**. Spotify Soloist stores the key through its own setup command.
3. In Spotify’s device picker, select **YouCloud**. Select a Spotify track in YouCloud. The app discovers the local port automatically.

If you run Spotify Soloist yourself, start it with a loopback listener such as `--ws 127.0.0.1:9090`. Use the automatic port if it uses the standard data directory, or enter your port in **Spotify audio**.

Soloist is installed and updated separately. Spotify advertises lossless on supported Premium configurations. YouCloud reports the playback source. Confirmation of actual stream quality, Free account restrictions and ads on Windows and Linux requires a live account test. Distribution of this integration requires confirmation of Spotify’s terms for this multi-service app.

Apple Music catalog browsing and sign-in remain available. Apple Music playback on Windows and Linux requires a supported provider path that can verify lossless. The desktop player shows an availability error when you select an Apple Music track.

## Build

Needs Rust, Node 22, Go (`web/helper/go.mod`), and on Linux `libwebkit2gtk-4.1-dev` plus the
GStreamer plugins (good, bad, libav).

```bash
npm ci --prefix ../web && npm ci
npm --prefix ../web run build          # the site the app serves
node scripts/build-sidecars.mjs         # the helper, for this machine
npm run build                           # installers (src-tauri/target/release/bundle)
```

For development, `cargo run` in `src-tauri` with `YOUCLOUD_HELPER_BIN` pointing at a built helper.

## Tests

```bash
npm test                                          # Rust: relay, loopback, bridge, sign-ins
scripts/selftest.sh shell bridge logins sc-writes # in the real webview (Linux: Xvfb + D-Bus)
node scripts/ytstream-test.mjs                    # helper sidecar: stand-in yt-dlp and Discord
node scripts/sidecars-test.mjs
scripts/second-instance-test.sh
spike/run.sh                                      # what this OS's webview plays
```

Self-tests run the app with `YOUCLOUD_SELFTEST=<script>`; sign-in tests use local fixture pages
(`YOUCLOUD_SELFTEST_FIXTURES=1`), never the real services. Signing in to the real services has to
be checked by hand.
