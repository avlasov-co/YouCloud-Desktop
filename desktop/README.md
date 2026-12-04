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

## Spotify playback, inside the app

Spotify's sound is made by this app: no separate player, no second window, no Spotify Connect
device to pair. The web player's audio is Widevine and the old key endpoints answer 404, so the app
uses the legacy access-point protocol through the bundled librespot client, with the token it
already mints from the listener's `sp_dc` (`src/spotify_audio.rs`, and
`desktop/src-tauri/examples/sp_probe.rs` for the measurement).

The tier comes first: Spotify's own account record decides whether an access point is contacted at
all, and only a streaming subscription gets one, because the client library ends the process when
the protocol is refused and that would take the app down. Free accounts keep the route the site
already had, the same recording matched in YouTube Music, Yandex Music or SoundCloud.
`src/audio_decode.rs` turns the encrypted Ogg into a format the webview can play, and the plaintext
is cached so a seek is a Range request against a local file (`src/loopback.rs`, `/<token>/sp/<id>`).

`YOUCLOUD_SP_NATIVE=0` switches the built-in client off. Stream quality, Free restrictions and ads
still need a live account test per platform, and distribution depends on Spotify's terms for a
multi-service app.

Apple Music catalog browsing and sign-in remain available. Apple Music playback on Windows and Linux requires a supported provider path that can verify lossless. The desktop player shows an availability error when you select an Apple Music track.

## Spicetify extensions

Settings offers a card that installs extensions written for Spicetify, the Spotify client mod, from
GitHub: repositories carrying the `spicetify-extension` topic, each read through its `manifest.json`
— the same index Spicetify's own marketplace uses. `src/extensions.rs` owns the folder, the
manifest, and the two hosts that are ever contacted; `web/src/lib/extensions.ts` runs what is
switched on, and `web/src/lib/spicetify.ts` is the API it runs against: playback, metadata, the
ticker, notifications, CSS and Web API calls, over this app's player.

Extensions that reach into Spotify's DOM or panels cannot work here and are reported as such rather
than loaded dead. Nothing is fetched or run without the listener asking for that extension by name.


## Build

See the [desktop build and service setup guide](../BUILD.md) for Windows, Linux and macOS commands.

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
