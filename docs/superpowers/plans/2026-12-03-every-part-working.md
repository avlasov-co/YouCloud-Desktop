# Every Part Working — Desktop Parity Plan

**Goal:** every part of YouCloud Desktop works on Windows, macOS and Linux: Spotify plays built into
the app (no Soloist, no second window), the listener's own files play lossless on every platform,
and the player reaches the features a desktop music app is expected to have. Android parity is the
reference for scope.

**Supersedes:** the Soloist integration in
[2026-12-02-desktop-provider-playback.md](2026-12-02-desktop-provider-playback.md) (Task 2) and the
"not delivered" line about lossless in
[2026-11-30-service-streaming.md](2026-11-30-service-streaming.md).

## Decisions

1. **Spotify: a native Rust client, default everywhere.** Decrypted audio is produced in the app
   (`file_key` + `keymaster` + AES-CTR) and served from the loopback, so there is no second window,
   no iframe and no separate process. Kill switch `YOUCLOUD_SP_NATIVE=0` and a Settings toggle.
2. **No DRM circumvention, and that does not block lossless.** Apple's lossless is FairPlay, whose
   keys are only ever released by an Apple engine to hardware it controls. There is no CDM on
   Windows or Linux that serves Apple lossless keys, so "Apple Music lossless on Windows" is not a
   missing feature but an unavailable one; building it would mean breaking a DRM system rather than
   using an API. This plan therefore delivers lossless where it is actually reachable:
   - the listener's own FLAC/ALAC/PCM files, decoded by the app and played lossless on every OS (M3, done);
   - Spotify's own FLAC where the account has it (M2);
   - Apple Music metadata and matching unchanged, with the existing explicit message where audio cannot be served.
3. **Full Android parity, in one plan.** Downloads, queue, sleep timer, crossfade, EQ, MPRIS/SMTC,
   output device choice, clips, live, and «Вместе».

## Milestones

### M1 — Foundations

- [x] Go in CI: already there. `.github/workflows/build-desktop.yml` uses `actions/setup-go@v6` with
  `go-version-file: web/helper/go.mod` and runs `go test ./...`. The plan's note that Go was "absent
  from this workspace" was about the local machine, not CI; nothing to do.
- [x] The webview spike in CI: also already there — the same workflow runs `desktop/spike/run.sh` on
  the Linux, Windows and macOS matrix entries and fails on any gating check.
- [x] macOS spike rows, measured on a Mac. `desktop/spike` was run here and wrote
  `results-darwin.json`, and `./run.sh` exits 0 on macOS. Written up in
  [webview-matrix.md](../../desktop/webview-matrix.md) under "macOS, measured on a Mac". Two checks
  reported false and both turned out to be the spike asking the wrong question, so `run.sh` now asks
  the right one:
  - `hls-js-*`: WKWebView has no MSE, so hls.js is unsupported — and the app never needs it there,
    because `state.svelte.ts` prefers native HLS and only builds hls.js when `canPlayType` for HLS is
    empty (which is true on WebKitGTK, false on macOS). HLS is now gated as a route, native *or*
    hls.js, the way the wave is gated as capture *or* element source.
  - `cookies`: Tauri's `cookies_for_url` finds nothing on macOS, and the app already knows —
    `desktop/src-tauri/src/cookies.rs` reads the WKWebView store through `objc2` under
    `#[cfg(target_os = "macos")]`. The spike measured an API the app avoids, so it is a note now.
    What is still unproven is the macOS path itself: a live sign-in on a Mac would be the evidence,
    and the spike cannot supply it.
- [ ] Linux progressive seek through MSE. Not started, and the macOS run narrowed its scope: seeking
  far ahead is fine on WKWebView, so this is WebKitGTK-only, and only for progressive (non-HLS) media.

### M2 — Spotify built into the app

The plan first said "hand-roll `file_key` + `keymaster` + AES-CTR". The wire spike
(`desktop/spike/spotify-wire.mjs`, results in `spotify-wire-darwin.json`) shows that route is gone,
and the spike plus `desktop/src-tauri/examples/sp_probe.rs` show what actually works:

| Question | Answer, from Spotify |
| --- | --- |
| `spclient` `metadata/4/track`, `audio-credentials`, `keymaster/v1/getkey`, `clientkeymgmt`, `track-to-host` | all **404** — the non-DRM audio routes no longer exist |
| legacy hosts `gs.`, `keymaster.`, `mediaserver.gv.ue2.`, `audio-ak.` | **do not resolve** |
| the web player's own bundle (371 chunks) | Widevine licence + `pssh_widevine`, and no `keymaster`/`file_key`/`OGG_VORBIS_96` strings at all |
| access points (`apresolve.spotify.com`) | **alive**: `ap-gew1:4070`, `ap-gue1:4070` accept TCP |
| does the AP protocol accept the token this app already mints from `sp_dc`? | **yes** — `Credentials::with_access_token` authenticated as the listener's own account, so no separate OAuth app registration is needed |
| what tier does that session report? | `type = "free"`, `catalogue = "free"` |
| does Spotify serve the legacy protocol to a free account? | **no** — the metadata request is denied (`INVALID_CREDENTIALS`), with librespot's own client id and with the web client id |

So the engine is **librespot 0.8 (MIT)** — core + audio + metadata + oauth, deliberately **not**
`librespot-playback`, because the app decrypts and hands bytes to the webview rather than owning an
audio device. The hand-rolled `keymaster` client is dropped as impossible.

**Hard limit, measured, not assumed:** Spotify gives free accounts no non-DRM audio path at all. The
web player plays them through Widevine CENC, and the legacy protocol refuses them. A free account
therefore cannot be played by a built-in client on any platform, and this is not a missing feature.
The app detects the tier and says so instead of failing silently.

- [x] Wire spike first, and a native probe: `desktop/spike/spotify-wire.mjs` and
  `desktop/src-tauri/examples/sp_probe.rs` (throwaway; its product is the table above).
- [x] `desktop/src-tauri/src/spotify_audio.rs`: the native client. It reuses the access token the
  relay already holds, checks the tier before connecting (librespot `exit(1)`s on a free account,
  which would take the whole app with it), resolves the track's best file, decrypts it with
  `AudioDecrypt`, and caches the plaintext per track. `check_tier` reads `product` from
  `api.spotify.com/v1/me`; `session()` refuses anything but `premium` before the access point is
  contacted, so librespot's `exit(1)` is never reachable from this app.
- [x] Served at `/<token>/sp/<id>.<ext>` on the loopback with Range, so a seek is a byte range. The
  extension is ignored on the way in — the format comes from Spotify's own file record — and the
  copy is fetched once and pruned oldest-first past 2 GiB.
- [x] Where the account cannot be played natively, the site keeps the existing route: audio matched
  through YouTube Music, SoundCloud and Yandex (`spotify.stream`), unchanged. `web/src/lib/live.ts`
  tries the loopback first and hands back a `next()` that falls to the matcher; a track the app
  already failed on is remembered (`yc.sp.native.failed`) so a queue is not retried one failure at a
  time.
- [x] `soloist.rs`, `web/src/lib/spotifySoloist.ts` and the Soloist block in Settings are deleted:
  the second window is gone, and its job is now done inside the app. The last mention of it, the
  "Spotify Soloist" label in `showPlayingVariant`, now names the real source instead.
- [x] `YOUCLOUD_SP_NATIVE=0` and a Settings toggle keep the matched-audio route reachable. The
  toggle says what Spotify itself reported about the account (`premium` / `free` / unknown) rather
  than guessing, and switching it mid-track re-resolves the source at once.

### M3 — Lossless for the listener's own files — done

The webview on Windows and most Linux installs has no ALAC decoder and, on Linux, often none for
FLAC either, so a lossless file there was skipped or silently downgraded. The app now reads what each
file really is and decodes it when the webview cannot.

- [x] `desktop/src-tauri/src/audio_decode.rs` — Symphonia (MPL-2.0, dependency only, licence in
  `licenses/Symphonia-MPL-2.0.txt`): `probe` for codec/rate/depth/channels, `decode_to_wav` keeping
  the source's own depth, and a decode cache stamped by size and mtime.
- [x] Byte-exact proof (`tests/audio_decode.rs`): a known signal is encoded to FLAC and ALAC with
  ffmpeg and must come back sample for sample, so a "lossless" badge is a byte comparison and not an
  extension. 24-bit stays 24-bit; a lossy source is reported lossy; junk fails loudly.
- [x] The scan carries it: `LocalTrack` gained `codec`, `lossless`, `bits`, `rate`, `channels`, read
  from the stream rather than the extension (an `.m4a` holds either lossy AAC or lossless ALAC), and
  `lo-library` passes them to the site.
- [x] `lo-dec/<id>` on the loopback serves the decoded PCM with Range, so a seek is a byte range and
  not a second decode. Decodes live in `decoded/` and are pruned oldest-first past 4 GiB.
- [x] The site asks for the decoded copy only when the webview cannot decode the codec itself
  (`canPlayType`), and never for a codec it does not recognise.
- [x] A `Lossless` / `Hi-Res` badge in a track row, from the header (`web/src/lib/quality.ts`).

### M4 — Player parity

- [x] One Web Audio graph instead of one per feature: `web/src/lib/audioGraph.ts` owns the context,
  every routed `<audio>` connects to a permanent input node, and the post chain can be swapped
  without touching them. `lib/hearing.ts` now routes through it, so the wave's analyser and the
  equalizer share one path rather than each building a context over the same element.
- [x] EQ: `web/src/lib/equalizer.ts`, ten bands (shelves at the ends, peaks between, ±12 dB), seven
  presets, kept in `yc.eq`. Off is a straight wire — nothing is routed while every band sits at 0,
  so a listener who never touches it keeps the bit-exact path. Proven in a real browser, not only in
  a unit test: `web/scripts/equalizer-audio-test.mjs` renders noise through the same filter chain
  in Chromium's `OfflineAudioContext` and asserts each band moves its own band and leaves the others
  alone.
- [x] Crossfade (off/3/5/8/12 s): `web/src/lib/crossfade.ts` holds the equal-power curve and the
  decision, the player drives it from the frame loop, and the incoming track is the one the prefetch
  already made ready, so a fade costs no extra fetch. A natural end mid-fade finishes the fade rather
  than advancing past the track already sounding; a pause holds both sides; a skip cancels it.
- [x] Sleep timer: `web/src/lib/sleepTimer.ts`, either a number of minutes or a number of tracks,
  kept across a reload, and a timer that ran out while the app was closed fires on the next look.
- [x] Output device picker via `setSinkId` on the context, with the honest message where the browser
  will not allow it (it does not on macOS) rather than a control that does nothing.
- [x] Now Playing / SMTC / MPRIS: already there — `mediaSession()` and `tellSession()` in
  `web/src/lib/state.svelte.ts` set the metadata, playback state and position state, which is how a
  webview reaches each OS's own media surface. The crossfade's promoted track now goes through the
  same path.
- [ ] Route all media through the loopback so it is CORS-readable and Web Audio is safe. Partly
  already true: `reach()` sends a service's served media through the Worker/loopback, and
  `readable()`/`waveRoute()` decide per URL what may be read. Making *everything* loopback-proxied
  is a change to the relay's host policy and to every service's playback path, and it is the one M4
  item that cannot be checked here — it needs live accounts on three OSes. Left open rather than
  done blind.
- [ ] Downloads and offline, using the same decode path for lossless files. Not started.
- [ ] Per-track effects beyond the EQ. Not started.

### M5 — Beyond audio

- [ ] Video clips, YouTube live and chat.
- [ ] Supabase party sync («Вместе»).

## Verification

Executed here: `cargo test --locked` (62 tests), `cargo clippy --all-targets` (no new warnings in
the changed files), `npm run check` (0 errors), and all 12 `npm run test:regressions` suites — one of them new,
`test:player` (equalizer maths, sleep timer, graph wiring). `test:eq` runs on its own because it
needs a browser: it renders the equalizer's filters through Chromium.

### Built and installed on macOS, 2026-12-04

`./scripts/build-macos.sh` produced `YouCloud.app` and `YouCloud_0.1.0_aarch64.dmg` (ad hoc signed,
hardened runtime, DMG checksum verified) and installed to `/Applications`. Against that release
binary, not a debug build:

- `desktop/scripts/selftest.sh shell bridge logins sc-writes` — all four pass in the real WKWebView.
- `desktop/scripts/second-instance-test.sh` and `close-test.sh` — pass.
- The app starts, and its loopback answers 403 to `/`, `/x/` and a made-up `/<token>/sp/<id>`, so
  the per-launch token is enforced in a release build.
- `go test ./...` in `web/helper`, and the Go sidecar builds and reports 1.1.0 from inside the bundle.

Two things had to be fixed to get there. `timeout` is not on macOS and is a trap under Git-Bash on
Windows, so `desktop/scripts/timeout.sh` supervises the process itself and exits 124 like coreutils;
`selftest.sh`, `close-test.sh` and `second-instance-test.sh` use it. And the two browser tests
hardcoded a Mac Chromium path, so `web/scripts/browser.mjs` now finds a browser (env `CHROMIUM`,
then Playwright's own, then its cache, then the system Chrome) and skips where there is none; the CI
workflow installs Chromium and runs `test:eq` and `test:sound` on all three OSes.

Not executed here, and still open: Windows and macOS webview matrix rows (no such host in this
workspace), a Linux or Windows build (the paired Linux host was unreachable, so
`scripts/build-linux.sh` and `scripts/build-windows.ps1` are written and syntax-checked but have not
been run on their own OS), real-device playback of a decoded 24-bit file on each OS, and everything
in M1, M2, M4 and M5.

### Free accounts and Spicetify extensions, 2026-12-04

Two things changed after that.

**A free Spotify account no longer stalls the queue.** The built-in client already refused a free
account before contacting an access point, but nothing on the web side ever learned: every track of
a free account asked the doomed route once and waited. `spotifyNative.markFailed` had no caller at
all. Now a native failure marks that track (`state.svelte.ts`, `recover`), the first failure also
asks the app for the account tier and caches it, and `live.stream` asks `spotifyNative.worthTrying`
so a known free account goes straight to the matched audio. Covered by
`web/scripts/desktop-provider-test.mjs`.

**Spicetify extensions load in the app.** `desktop/src-tauri/src/extensions.rs` owns the folder,
the manifest, and the marketplace (GitHub's `spicetify-extension` topic, the same index Spicetify's
own marketplace reads); `web/src/lib/spicetify.ts` is a real subset of the Spicetify API over this
app's player; `web/src/lib/extensions.ts` runs what is switched on and names what cannot run;
`ExtensionsCard.svelte` is the listener's side. Tests: `desktop/src-tauri/tests/extensions.rs`
(nine cases: folder and path rejection, manifest parsing, the enable/disable round trip, install
atomicity) and two new web suites, `spicetify-test.mjs` (the API surface in a sandbox) and
`extensions-card-test.mjs` (the card against a stand-in app over the real bridge).

Writing those tests found five bugs that would have shipped: the manifest parsed by `list()` was
thrown away, so no extension could ever find its script; `Tags` was an untagged enum with a unit
variant first, which matches anything, so tags never parsed; `.` and `..` passed `split_repo` and
would have gone into a URL; a rejected install left a half-written folder behind; and
`getProgress`/`getDuration` returned seconds where Spicetify's contract is milliseconds, which
would have made every clock in every extension read wrong. The loader also read `mainSource` from
the call that does not return it, and the card read results before the startup load had finished.

Executed for this batch: `cargo test --locked` (71 tests, 9 new), `cargo clippy --all-targets` (the
same four pre-existing warnings, none in the new files), `npm run check` (0 errors), all 14
`test:regressions` suites, `test:eq` and `test:sound`, and `go test ./...`.

Still not executed here, and it cannot be from this workspace: playing anything with a real Spotify
account, free or premium (no account, and no way to sign in from here); installing a real extension
from the marketplace, which needs network access from the app itself; and whether a given third-party
extension works, which depends entirely on which parts of Spicetify it uses. The card reports an
extension it cannot run instead of pretending; that report is the honest boundary.

### YouTube Music starts at the same speed as the other services, 2026-12-04

Reported from the installed app: Spotify took a long time to start and then played, YouTube Music was
slow the same way, and SoundCloud was near-instant. The Settings default had YouTube Music as the
primary source for matched audio, so every track paid whatever YouTube's first route needed. Two
separate causes, both fixed.

**A track was played before the element could play it.** The native Spotify loopback does not answer
until the whole track has been downloaded and decrypted, so `audio.play()` was called while WebKit
still had no metadata and rejected with `NotSupportedError` — the "The operation is not supported."
toast — while the fallback was still starting. `readyToPlay()` in `web/src/lib/state.svelte.ts` now
waits for the element to have a usable ready state before calling `play()`, in both `loadCurrent` and
`takeOver`, and a failure is not retried twice over. Formats were ruled out first rather than
assumed: `desktop/spike` now checks Ogg/Vorbis and FLAC in WKWebView and both pass, so the toast was
never about the codec.

**Nothing was ever prefetched from a desktop provider.** `upcoming()` excluded desktop-provider
tracks, so every Spotify track paid full download-and-decrypt at play time instead of in advance.
They are prefetched now.

**YouTube's routes were a queue and are now a race.** `stream()` used to try yt-dlp alone first — a
120 s budget on the JS side inside a 60 s timeout on the Go side, sometimes twice — and only then the
anonymous browse request, then a cold player script, then `TV`, then `WEB_EMBEDDED`. yt-dlp is the
route that gets past "confirm you're not a bot" and a stream cut off at its first megabyte, so it
cannot simply be dropped; it also should not be waited for. In `web/src/lib/services/youtube.ts` all
of them are asked at once and the first usable answer wins:

- yt-dlp is waited for `YTDLP_GRACE` (6 s) and then left running detached, so its late link is kept
  and the next ask for that video is instant. `YTDLP_PATIENCE` strikes (too slow, or failed) pause it
  for `YTDLP_COOLDOWN` (5 min) so a whole queue does not each pay a minute.
- The two cheap routes — the anonymous `VR` request and the signed-in client that gave the last
  track's sound — are asked alongside it. The remaining signed-in clients are asked one at a time
  only if that pair refuses: prefetch readies three tracks ahead, and every extra client asked per
  track is three times the requests YouTube counts.
- If everything refuses, the yt-dlp call that is still running is awaited rather than thrown away.
- The first refusal is what the listener sees ("confirm you're not a bot", "YouTube asks you to
  sign in"); later ones only add to it.
- `warm()` loads the player script and checks the helper in the background, from a `$effect` that
  runs only on the desktop host, only when YouTube can actually be a sound source, and never under
  `saveData`.

Covered by `web/scripts/youtube-route-test.mjs` (first answer wins, yt-dlp inside its grace wins, a
late link kept rather than waited for, the cooldown after two strikes, the actionable first refusal
kept, the signed-in fallback chain, a broadcast marked live). Writing it caught a real bug: yt-dlp is
both in the race and awaited on its own, so a late arrival that also won was counted twice and could
burn both strikes at once.

Executed for this batch: `npm run check` (0 errors), all 15 `test:regressions` suites, `test:eq`,
`test:sound`, `go test ./...`, `cargo test --locked`.

Still not executed here: how long a real track actually takes to start on a real account, which is
the whole point of the change and can only be measured by the listener. The ranking is unchanged, so
choosing SoundCloud as the primary source in **Settings → Spotify audio** remains the other lever.

### Windows and Linux build on CI, 2026-12-04

The desktop workflow had never produced a Windows or Linux installer: every run had lost at least one
job, and the release job had never run at all. Four separate causes, each found in a runner log rather
than guessed at.

**x86_64 Linux filled the disk.** The job failed inside the webview spike with no log to read, and the
job's own annotation was the runner's `IOException: No space left on device` while writing its worker
log — the spike did not fail, the disk ran out under it. Most of the cost was ours: `cargo test`
leaves about 18 GB of debug objects in `desktop/src-tauri/target`, and nothing later in the job reads
them (the spike builds into `desktop/spike/target`, the installers into `target/<triple>/release`).
The workflow now drops the test build once the tests are done, prunes Docker images on Linux, and
prints `df` around both so a future disk failure reads as a disk failure instead of a product
failure.

**Two Windows self-tests imported a path as a module.** `ytstream-test.mjs` spawned `selftest.sh`
directly (`EFTYPE`), and `sidecars-test.mjs` did `await import(path.join(here, …))`, which on Windows
is `D:\a\…` — the ESM loader reads that as the `d:` scheme and refuses it with
`ERR_UNSUPPORTED_ESM_URL_SCHEME`. A bare path is not a module specifier: the first goes through `sh`,
the second through `pathToFileURL`.

**A browser test raced vite's first compile.** The Sound card test failed on Windows with the locator
already resolved as visible: the dev server was still transforming the settings route when the 30 s
wait ran out. The browser tests that navigate to a route now share `web/scripts/vite-page.mjs`, which
warms the entry and the pages before the browser starts, so a timeout means a broken page rather than
a slow first build.

**The last Windows step used the wrong `timeout`.** It ran the installed app under a bare
`timeout 320`, and the `timeout.exe` Git-Bash finds on Windows waits for a keystroke instead of for
the command — the very trap `desktop/scripts/timeout.sh` was written for. The step now uses that
supervisor and has its own `timeout-minutes`, so a mistake in the supervisor cannot hold a job open.

Also from this pass: the spike needed `icons/icon.ico` to build on Windows at all, and the workflow's
concurrency group now separates a push from a dispatch, because a push that raced a release dispatch
used to take half the matrix down with it.

macOS is the one platform CI could not build here: the job was cancelled by GitHub itself — "The job
was not acquired by Runner of type hosted even after multiple attempts", alongside a notice about
macOS arm64 capacity. That is a runner-side shortage, not a failure of the app, and it is retried.

What CI proves, and what it does not: a green job means the installers built, the spike's gating
checks passed in that OS's real webview, the self-tests passed in the built app, and on Windows the
installed app started with no console window. It does not mean a listener has played anything on that
OS — signing in, real streams, and real lossless files still need a person at a real machine.
