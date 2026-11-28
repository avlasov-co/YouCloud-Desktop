# YouCloud Desktop — Phase 1 Implementation Plan (Tauri)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A standalone YouCloud desktop app for Linux, Windows and macOS that runs the existing Svelte site in the system webview, with the Cloudflare Worker, the browser extension and the extension half of the Go helper replaced by a Rust backend.

**Architecture:** The Android app (67k lines of Kotlin on Media3, Nearby, Glance, Cast) is not ported. The app wraps `web/`, which already talks to a "host" over `window.postMessage` (`web/src/lib/extension.ts`, `yc:'page'` ↔ `yc:'ext'`). An initialization script in the Tauri webview answers that protocol by invoking Rust commands. Rust does every upstream request itself (reqwest, any headers, the listener's own IP). Media and `/x/` traffic go through a **loopback HTTP server** in Rust, not through the custom scheme: Tauri scheme responses are fully buffered (`Cow<'static, [u8]>`), and on Linux the scheme handler gets no request headers, `Range` included. yt-dlp and Discord come from the existing Go helper, run as a Tauri sidecar over its existing Native Messaging framing.

**Tech Stack:** Tauri ≥ 2.12 (Rust), tokio, axum (loopback server), reqwest (`stream`, `rustls-tls`), `tauri-plugin-single-instance`; existing Go helper (`web/helper`) as `externalBin`; Node 22 test scripts with `node:assert` for site-side tests (the repo's pattern); `cargo test` for Rust.

**Spec:** No separate spec. **Decisions** below are binding; executors read them as the spec.

## Decisions

| # | Decision | Why |
|---|---|---|
| D1 | Tauri 2 with the system webview | No bundled Chromium. The cost: three different engines (WebView2 = Chromium on Windows, WKWebView on macOS, WebKitGTK on Linux). Task 0 measures what each one actually plays before anything else is built on it. |
| D2 | Site from Tauri's own `frontendDist`; all `/x/` and media from a loopback server `http://127.0.0.1:<random>/<token>/x/…` | Loopback gives streaming bodies, `Range` and seeking on every OS. It also sets CORS for the app origin, which makes YouTube audio readable for the player wave without the header rewriting Electron had. |
| D3 | One proxy policy, two implementations | `SERVICES`/`PASS`/`FORBIDDEN`/`DROP` move from `worker/index.ts` to `web/worker/services.json`. The Worker (TS) imports it, the Rust relay `include_str!`s it, and both run the same case file `web/worker/proxy-cases.json`. |
| D4 | Go helper as sidecar for yt-dlp, JS runtime and Discord | `web/helper` already downloads yt-dlp (checksummed, arm64-aware), Deno and Discord IPC, and has test hooks (`YOUCLOUD_YTDLP`, `YOUCLOUD_HELPER_HOME`, `YOUCLOUD_DISCORD_PIPE`). It needs one new flag, `--serve`. Rewriting it in Rust is optional later. |
| D5 | The site learns a new host name, `'desktop'` | Capability gates move from `host === 'masaki'` to `builtIn()`. Masaki's glass layout stays Masaki-only. |
| D6 | Bridge reports version `0.13.0`, capabilities `['sc-page-writes','sp-login','yt-video','presence']`, plus `proxyBase` | Matches Masaki's bridge, so every existing version gate already passes. `presence` and `proxyBase` are new. |
| D7 | Header sniffing becomes page-side capture | No webview request interception in Tauri. SoundCloud and Spotify tokens are captured in their own hidden webviews: an initialization script wraps `fetch`/`XHR`, and Rust polls it with `eval_with_callback`. No remote page ever gets IPC. Yandex's token is read from the redirect in `on_navigation`. YouTube signing reads `SAPISID` with `cookies_for_url` (HttpOnly included). |
| D8 | SoundCloud keeps the public-Worker fallback | The site's media fallback exists because SoundCloud is blocked in some regions without a VPN. A loopback proxy on the same blocked IP would silently remove it. |

## Global Constraints

- New top-level `desktop/` (Tauri project: `desktop/src-tauri/`, frontend = `../web/dist`). `web/` stays deployable (`npm run check`, `npm run build`, `npm run test:regressions` pass).
- Windows: `use_https_scheme(true)` so the app origin is `https://tauri.localhost`. macOS/Linux origin: `tauri://localhost`. These two (+ `http://localhost:5190` in dev) are the only origins the loopback server and the bridge accept.
- Loopback: bind `127.0.0.1` only, port 0 (OS-chosen), path token = 32 random bytes hex, new each launch. Reject a request whose `Origin` is present and not an app origin, and a `Host` other than `127.0.0.1:<port>`.
- IPC commands (`yc_hello`, `yc_fetch`, `yc_call`, `yc_yt_stream`, `yc_presence`) granted by capability only to window label `main`; login and worker webviews get no capabilities.
- Allowed upstream hosts = `services.json` suffixes, unchanged.
- Bridge version `'0.13.0'`; host `'desktop'`.
- Public Worker fallback base: `https://youcloud.inkerror67.workers.dev/x/`.
- Never call `cookies()`/`cookies_for_url()` from a sync command or event handler (Tauri docs: can deadlock on Windows). Only `cookies::for_url` (async, `spawn_blocking`) calls them.
- Window min 960×600. License GPL-3.0 (upstream is GPL-3.0); code ported from Masaki/extension cites its source file.
- Targets: Linux deb + rpm + Flatpak (x64, arm64), Windows NSIS (x64, WebView2 bootstrapper), macOS dmg (universal).

## Review Focus

1. **Another program or website hits the loopback port**: a local process or a page in the listener's browser guesses the port and uses it as an open proxy with the listener's cookies. Expected: 403 without the token, 403 with a foreign `Origin` or `Host`. → Task 2 tests `rejects without token`, `rejects foreign origin`, `rejects rebinding host`.
2. **Seeking in a long track on Linux.** Expected: jumping to 8:00 in a 10-minute track starts playing there, without downloading the whole file first. → Task 2 test `range passes through as 206`; Task 0 matrix row `seek`.
3. **Restart keeps sign-ins.** Expected: no re-login after quitting. → Task 5a test `cookies survive restart`.
4. **SoundCloud from a blocked region.** Expected: tracks and covers still load. → Task 1 case `soundcloud-network-error-falls-back`.
5. **Windows sign-in hangs**, from the `cookies_for_url` deadlock. Expected: `yt-account` answers within 5 s. → Task 5a self-test `yt-account answers` on the Windows CI runner.

---

### Task 0: Webview capability spike (gate for everything after it)

**Files:**
- Create: `desktop/spike/` (throwaway Tauri app + `spike/fixtures/`: `tone.mp3` 10 min, `tone.m4a`, `tone.webm` (Opus), `hls/index.m3u8` + 10 `.mp3` segments)
- Create: `docs/desktop/webview-matrix.md` (the result, kept)

**Interfaces:**
- Produces: the matrix, which decides three switches used later: `PREFER_M4A` (Task 4, if Opus/WebM fails on any WebKit), `FORCE_HLSJS` (Task 4, if native HLS is missing), `WAVE_VIA_SOURCE` (Task 4, if `captureStream` is missing).

- [ ] **Step 1: Build the spike.** Same loopback design as D2, minimal: axum serves `fixtures/` with `Range` and `Access-Control-Allow-Origin: <app origin>`. The page runs each check and calls `invoke('done', results)`. Rust writes `results.json` and exits 0. Run with `SPIKE=1` on each OS (CI runners: `ubuntu-24.04` with `libwebkit2gtk-4.1` + `gstreamer1.0-plugins-{good,bad}` + `gstreamer1.0-libav`, `windows-latest`, `macos-latest`).
- [ ] **Step 2: Checks**, each `pass|fail` + detail:
  - `mp3`, `m4a`, `webm-opus`: `<audio>` reaches `playing` and `currentTime > 1`.
  - `seek`: set `currentTime = 480` on `tone.mp3` → `playing` within 3 s, and the server logged a `Range: bytes=N-` with N > 0.
  - `hls-native`: `canPlayType('application/vnd.apple.mpegurl')` and plays; `hls-js`: hls.js (from `web/node_modules`) plays the same playlist.
  - `loopback-from-app-origin`: a `fetch` from the app origin to loopback succeeds (no mixed-content block).
  - `capture-stream`: `el.captureStream` exists; `media-element-source`: `createMediaElementSource` on a `crossOrigin='anonymous'` element feeds an AnalyserNode with non-zero data.
  - `cookies`: a second webview loads a fixture page setting an HttpOnly cookie via the loopback server; `cookies_for_url` sees it from the main process.
  - `init-script-subframe`: an initialization script also runs in a cross-origin iframe (needed for D7 capture).
- [ ] **Step 3: Write** `docs/desktop/webview-matrix.md` (OS × check) and set the three switches. **Stop and report** if `seek` or `loopback-from-app-origin` fails on any OS: D2 is then wrong and the plan changes.
- [ ] **Step 4: Commit** `spike(desktop): webview media/cookie capability matrix`.

### Task 1: Shared proxy policy and conformance cases

**Files:**
- Create: `web/worker/services.json`, `web/worker/proxy.ts`, `web/worker/proxy-cases.json`
- Modify: `web/worker/index.ts` (handler + `Env` only)
- Test: `web/scripts/proxy-test.mjs`; add to `test:regressions` in `web/package.json`

**Interfaces:**
- Produces: `services.json` = `{ services: { suffixes: string[]; profile: { ua?: string; origin?: string; referer?: string } }[], pass: string[], forbidden: Record<string,string>, drop: string[], soundcloudSuffixes: string[] }`. The `ua` strings move here verbatim.
- Produces: `proxy(request: Request, url: URL, options?: { fetcher?: typeof fetch; fallbackBase?: string; prefix?: string }): Promise<Response>`.
- Produces: `proxy-cases.json` = `{ name, request: { method, url, headers }, upstream: { status, headers, body } | { throws: true }, expect: { status, upstreamUrl?, upstreamHeaders?, headers?, absentHeaders?, body?, fallbackUrl? } }[]`. Task 2 runs the same file.

- [ ] **Step 1: Write the cases.** One case each: `host-not-allowed` (403 `{"error":"host not allowed: evil.com"}`), `foreign-origin` (403), `x-yc-cookie-becomes-cookie`, `x-yc-origin-dash-deletes-origin`, `redirect-inside-services-rewritten` (`/x/api-v2.soundcloud.com/next`), `redirect-outside-dropped`, `hls-playlist-rewritten` (`https://cf-hls-media.sndcdn.com/seg1.mp3` → `/x/cf-hls-media.sndcdn.com/seg1.mp3`), `soundcloud-network-error-falls-back` (fallbackUrl `https://youcloud.inkerror67.workers.dev/x/api-v2.soundcloud.com/me`, original `x-yc-*` forwarded), `yandex-network-error-no-fallback` (502), `no-fallback-base-is-502`.
- [ ] **Step 2: Write** `proxy-test.mjs`: transpile `proxy.ts` like `bridge-capabilities-test.mjs` does, run every case with a recording fake fetcher. **Run** → FAIL.
- [ ] **Step 3: Implement.** Move the tables to JSON and `proxy` to `proxy.ts`. Fallback only when `fallbackBase` is set, the host is in `soundcloudSuffixes` and the fetcher **threw**. `prefix` defaults to `'/x/'` and is what rewritten `location`/playlist URLs start with.
- [ ] **Step 4: Run** `node scripts/proxy-test.mjs && npm run check && npm run build` → PASS.
- [ ] **Step 5: Commit** `refactor(web): proxy policy as data + shared conformance cases`.

### Task 2: Rust relay + loopback server

**Files:**
- Create: `desktop/src-tauri/Cargo.toml`, `desktop/src-tauri/src/{lib.rs,policy.rs,relay.rs,loopback.rs}`
- Test: `desktop/src-tauri/tests/{conformance.rs,loopback.rs}`

**Interfaces:**
- Consumes: `services.json`, `proxy-cases.json` (Task 1) via `include_str!("../../../web/worker/…")`.
- Produces: `policy::Policy::load() -> Policy`, `Policy::profile_of(&self, host: &str) -> Option<&Profile>`.
- Produces: `relay::Relay::new(policy, client: reqwest::Client, fallback_base: Option<Url>)`; `async fn Relay::forward(&self, req: RelayRequest) -> Result<RelayResponse, RelayError>` (streaming body). Used by loopback and by `yc_fetch` (Task 5a).
- Produces: `loopback::start(relay: Arc<Relay>, app_origins: Vec<String>) -> Loopback { base: Url /* http://127.0.0.1:P/<token> */ }`.

- [ ] **Step 1: Write** `conformance.rs`: every case in `proxy-cases.json` against `Relay` with a wiremock-style local upstream (or an injected transport trait, `Upstream`, whose test impl replays `upstream`). Use the same assertions as the TS test.
- [ ] **Step 2: Write** `loopback.rs`: `rejects without token` (`/x/lrclib.net/…` → 403); `rejects foreign origin` (`Origin: https://evil.com` → 403); `rejects rebinding host` (`Host: evil.com` → 403); `range passes through as 206` (`Range: bytes=1000-` → upstream got the same header, response 206 with `content-range`); `cors for app origin` (`Origin: tauri://localhost` → `access-control-allow-origin: tauri://localhost`, `OPTIONS` preflight 204); `playlist rewritten to token base` (segments become `/<token>/x/…`); `body streams` (first byte arrives before a slow upstream finishes).
- [ ] **Step 3: Run** `cargo test` → FAIL.
- [ ] **Step 4: Implement.** reqwest client with `redirect(Policy::none())`, no cookie store (cookies come only as `x-yc-cookie` or from Task 5a's signer). The loopback rewrites with `prefix = "/<token>/x/"`.
- [ ] **Step 5: Run** `cargo test` → PASS. **Commit** `feat(desktop): rust relay + loopback proxy, conformance with the Worker`.

### Task 3: Tauri shell

**Files:**
- Create: `desktop/src-tauri/tauri.conf.json`, `desktop/src-tauri/capabilities/main.json`, `desktop/src-tauri/src/main.rs`, `desktop/src-tauri/src/selftest.rs`, `desktop/package.json` (scripts: `dev`, `build`, `selftest`)
- Modify: `desktop/src-tauri/src/lib.rs`

**Interfaces:**
- Consumes: `loopback::start` (Task 2).
- Produces: `AppState { relay: Arc<Relay>, loopback: Loopback }` managed state; `YOUCLOUD_SELFTEST=<file.js>`: runs that script in the main webview after load, which calls `invoke('selftest_done', { ok: bool, results })`; the process exits 0/1. All later e2e checks use this, which works on all three OSes (unlike `tauri-driver`, which has no macOS).

- [ ] **Step 1: Write** `desktop/selftest/shell.js`: page origin is an app origin; `#app` has children within 15 s; reload of `/artist/123` renders the app (SPA fallback); `localStorage` survives a reload. **Run** `npm run selftest -- shell` → FAIL.
- [ ] **Step 2: Implement.** `frontendDist: "../../web/dist"`, `beforeBuildCommand: "npm --prefix ../web run build"`. If Tauri's asset resolver doesn't fall back to `index.html` for extensionless paths, add that in `register_asynchronous_uri_scheme_protocol`-free form via `tauri::Builder::on_page_load` redirect. Pick whichever the test proves, and note it in the commit. Single-instance plugin: the second launch focuses `main`. Start loopback in `setup`.
- [ ] **Step 3: Second-instance check:** a script starts the app, starts it again, asserts the second process exits 0 within 5 s and the first still has one window.
- [ ] **Step 4: Run** → PASS. **Commit** `feat(desktop): tauri shell serving web/dist`.

### Task 4: Site changes for the desktop host

**Files:**
- Modify: `web/src/lib/extension.ts` (`builtIn`, `proxyBase`, gates in `hostStreams`, `soundCloudWrites`, `helperPossible`, `mediaRelay`, `youtubeReadable`, `spotifySupported`)
- Modify: `web/src/lib/net.ts` (`viaWorker`)
- Modify: `web/src/lib/hearing.ts` (wave fallback, if `WAVE_VIA_SOURCE`)
- Modify: `web/src/lib/state.svelte.ts:232` (hls.js choice, if `FORCE_HLSJS`); `web/src/lib/services/youtube.ts:884` (format order, if `PREFER_M4A`)
- Modify: `web/src/lib/presence.svelte.ts:22`, `web/src/lib/services/youtube.ts:1036`, `web/src/components/ExtensionCard.svelte:40,63-64`, `web/src/lib/i18n/en.ts`
- Test: `web/scripts/bridge-capabilities-test.mjs`, new `web/scripts/net-base-test.mjs`

**Interfaces:**
- Produces: `builtIn(): boolean` (`host === 'masaki' || host === 'desktop'`); `proxyBase(): string` (hello's `proxyBase`, else `''`); `viaWorker(url)` = `proxyBase() + '/x/' + host + path + search`.
- Consumes: switches from Task 0.

- [ ] **Step 1: Extend tests.** `bridge-capabilities-test.mjs`: hello `{version:'0.13.0',host:'desktop',capabilities:['sc-page-writes','sp-login','yt-video','presence'],proxyBase:'http://127.0.0.1:5555/abc'}` → `builtIn()`, `soundCloudWrites()`, `spotifySupported()`, `mediaRelay()`, `youtubeReadable()` true; `helperPossible()` false; `dataset.host === 'desktop'`; `proxyBase() === 'http://127.0.0.1:5555/abc'`. A `proxyBase` from a foreign-source hello is ignored. `net-base-test.mjs`: with that base, `viaWorker('https://api-v2.soundcloud.com/me?x=1') === 'http://127.0.0.1:5555/abc/x/api-v2.soundcloud.com/me?x=1'`; without it, `'/x/api-v2.soundcloud.com/me?x=1'`. `proxyBase` that isn't `http://127.0.0.1:<port>/<hex>` → ignored (a page can't redirect traffic elsewhere).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** the gates and base. `ExtensionCard` for `'desktop'`: `tr('Встроено в YouCloud')` / `tr('Приложение само ходит в Яндекс, YouTube и Spotify с твоего IP — расширение не нужно.')`; `youtube.ts:1036` desktop copy `tr('Эфиры YouTube играют в новой версии YouCloud — обнови приложение')`; both in `en.ts`. `presence.svelte.ts`: send when `capabilities.has('presence')`. Switch-dependent changes: `hearing.ts` uses `createMediaElementSource` only when `captureStream` is absent **and** the element's src starts with `proxyBase()` (always CORS-readable, so a refusal can't mute the music). `state.svelte.ts` uses hls.js whenever native HLS failed in Task 0. YouTube prefers `audio/mp4` over `audio/webm` when `canPlayType('audio/webm; codecs="opus"') === ''`, a probe rather than a host check.
- [ ] **Step 4: Run** `npm run check && npm run test:regressions && node scripts/net-base-test.mjs` → PASS. **Commit** `feat(web): desktop host, loopback proxy base, webkit fallbacks`.

### Task 5a: Bridge core — script, commands, YouTube signing

**Files:**
- Create: `desktop/src/bridge.js` (initialization script for `main` only)
- Create: `desktop/src-tauri/src/{bridge.rs,cookies.rs,youtube_auth.rs}`
- Test: `desktop/selftest/bridge.js`, `desktop/src-tauri/tests/youtube_auth.rs`

**Interfaces:**
- Consumes: `Relay::forward` (Task 2), `proxyBase` field (Task 4).
- Produces (JS↔Rust): `yc_hello() -> { version, capabilities, proxyBase, tokens }`; `yc_fetch(req: FetchRequest) -> Answer` (shape = `ExtensionInit` + `url`; answer = `{status,statusText,headers,body,base64}` | `{error}`); `yc_call(name: String, args: Option<Map>) -> Answer`; events `yc:token` `{kind,token,expiresIn?,clientToken?,expiresAt?}`, `yc:event`.
- Produces (Rust): `cookies::for_url(app, url) -> Vec<Cookie>` (async); `youtube_auth::sapisid_hash(sapisid: &str, origin: &str, now_secs: u64) -> String` = `"SAPISIDHASH {ts}_{sha1(ts + ' ' + sapisid + ' ' + origin)}"` (as Masaki `sapisidAuthorization` with `full=false`; port the `full=true` triple header too).

- [ ] **Step 1: Write tests.** `youtube_auth.rs`: a fixed vector computed with Masaki's TS function (`sapisid='abc'`, origin `https://music.youtube.com`, ts `1700000000`) equals the Rust output. `selftest/bridge.js`: ping → hello `host:'desktop'`, `version:'0.13.0'`, capabilities as D6, `proxyBase` matches the loopback pattern; `fetch` to `https://evil.com/` → `error:'not allowed'`; the same message posted from an iframe gets no response within 2 s; `cookies survive restart` (selftest sets a cookie on `music.youtube.com` via a webview, restarts with `YOUCLOUD_SELFTEST_PHASE=2`, `cookies::for_url` still returns it); `yt-account answers` within 5 s.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** `bridge.js` is Masaki `preload/guest.ts` §8 minus glass/theme/transparency, using `window.__TAURI_INTERNALS__.invoke` and `listen`. `yc_fetch` with `session` set: the `cookie` header comes from `cookies::for_url`, plus `authorization` from `sapisid_hash`, the YouTube profile origin and referer, and `x-goog-authuser: 0` (port the per-mode details from Masaki `relay()` lines 174–280). Binary answers are base64.
- [ ] **Step 4: Run** → PASS. **Commit** `feat(desktop): bridge core and youtube signing`.

### Task 5b: Sign-ins and session renewal

**Files:**
- Create: `desktop/src-tauri/src/logins.rs`, `desktop/src/capture.js` (init script for hidden service webviews)
- Test: `desktop/src-tauri/tests/logins.rs`, `desktop/selftest/logins.js`

**Interfaces:**
- Produces: `yc_call` names `ya-login`, `sc-login`, `sc-token`, `sc-renew`, `yt-login`, `yt-cookies`, `sp-login`, `sp-token`, `sp-renew`, with the same args and results as Masaki `call()` (lines 526–565).
- Produces: `logins::yandex_token_from(url: &Url) -> Option<(String, u64)>`; `capture.js` sets `window.__ycCaptured = { scAuth?: string, spAuth?: string, spClient?: string }` from outgoing `fetch`/`XHR` headers.

- [ ] **Step 1: Write tests.** `yandex_token_from("https://music.yandex.ru/#access_token=T&expires_in=31536000")` → `("T", 31536000)`; no token → `None`. Selftest with fixture pages on the loopback (no real services): a "spotify" fixture issuing `fetch` with `authorization: Bearer X` and `client-token: Y` → `sp-token` returns `{token:'X',clientToken:'Y'}`; `sc-renew` with `stale:'old'` and a fixture whose cookie `oauth_token=new` → returns `'new'` within 25 s; a login window closes itself once its token arrives.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** Login = a new window (label `login-<n>`, no capabilities) sharing the default data store. Yandex: `on_navigation` → `yandex_token_from` → emit `yc:token` → close. SoundCloud: `oauth_token` from `cookies::for_url`; renew = hidden muted webview on `soundcloud.com` with `capture.js`, poll `eval_with_callback("JSON.stringify(window.__ycCaptured||{})")` every 500 ms, up to 25 s (Masaki `renewSoundCloud`). Spotify: same hidden-webview pattern on `open.spotify.com`; `sp_dc` cookie removal clears the cache (Masaki `watchCookies`, polled every 60 s since Tauri has no cookie events). Every `eval_with_callback` script is wrapped in `try{…}catch(e){return JSON.stringify({error:String(e)})}` (Tauri ignores exceptions on Windows).
- [ ] **Step 4: Run** → PASS. **Manual pass** with real accounts on each OS available: sign in to all four, restart, play one track per service. Record the result in the PR.
- [ ] **Step 5: Commit** `feat(desktop): service sign-ins and renewal without request interception`.

### Task 5c: SoundCloud page writes and captcha

**Files:**
- Create: `desktop/src-tauri/src/sc_writes.rs` (port of Masaki `src/main/soundcloudWrites.ts`)
- Test: `desktop/selftest/sc-writes.js`

**Interfaces:**
- Produces: `yc_call('sc-request', args)` and `yc_call('sc-captcha', args)`, same contract as Masaki `SoundCloudPageWrites` (one retry, cancel ends the pending action).

- [ ] **Step 1: Write the test** with a loopback fixture "soundcloud" that answers the first write 403 + a `captcha-delivery.com` URL, then 200: `sc-request` → result `{captcha:url}`; `sc-captcha` shows the hidden webview as a visible window; after the fixture flips, retry → 200; a second retry is refused.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement**: the hidden `soundcloud.com` webview performs the write via `eval_with_callback` (same cookies, same page as the captcha). **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(desktop): soundcloud writes in their own page`.

### Task 6: yt-dlp and Discord through the Go helper sidecar

**Files:**
- Modify: `web/helper/main.go` (`--serve`), `web/scripts/helper-build.ts` (Linux targets + Tauri triple names)
- Create: `desktop/src-tauri/src/helper.rs`
- Modify: `desktop/src-tauri/tauri.conf.json` (`bundle.externalBin: ["binaries/youcloud-helper"]`)
- Test: `web/helper/main_test.go`, `desktop/src-tauri/tests/helper.rs`, `desktop/selftest/ytstream.js`

**Interfaces:**
- Consumes: helper messages `{type:'hello'|'yt-stream'|'presence', id, videoId?, fresh?, live?, cookies?, track?}` → `{id, value?|error?}`, framed `u32 LE length + JSON` (existing `native.go`).
- Produces: `helper::Helper::spawn(app) -> Helper`, `async fn request(&self, msg: Value) -> Result<Value>`; commands `yc_yt_stream(videoId, fresh, live, video) -> Answer`, `yc_presence(track: Option<PresenceTrack>)`.
- Build output names: `youcloud-helper-x86_64-unknown-linux-gnu`, `-aarch64-unknown-linux-gnu`, `-x86_64-pc-windows-msvc.exe`, `-aarch64-apple-darwin`, `-x86_64-apple-darwin` (Tauri sidecar convention).

- [ ] **Step 1: Write tests.** Go: `fromBrowser`-independent `--serve` enters `serve()` (run with `--serve`, write a framed `hello`, read `{version}`). Rust: framing round-trip with a fake sidecar script; a sidecar that dies is respawned on the next request. Selftest with `YOUCLOUD_YTDLP` = fake (prints scripted `-j` JSON) and `YOUCLOUD_HELPER_HOME` = temp: page `yt-stream` → `value.url === 'https://rr1---.googlevideo.com/fake'`; `presence` with `YOUCLOUD_DISCORD_PIPE` = fake pipe → the pipe receives a `SET_ACTIVITY` frame.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** `--serve` is one `case` in `main.go`. `yc_yt_stream` passes YouTube cookies from `cookies::for_url` (the helper only uses them after a refusal without them, as today). `fresh` → helper's existing `fresh` field. The helper is spawned lazily on the first `yc_yt_stream`/`yc_presence` and killed on app exit.
- [ ] **Step 4: Run** `go test ./... && cargo test && npm run selftest -- ytstream` → PASS. **Commit** `feat(desktop): yt-dlp and discord via helper sidecar`.

### Task 7: Packaging and CI

**Files:**
- Modify: `desktop/src-tauri/tauri.conf.json` (`bundle`), add `desktop/flatpak/io.github.gxuser7.YouCloud.yml`
- Create: `.github/workflows/build-desktop.yml`

- [ ] **Step 1: Bundle config.** `identifier: io.github.gxuser7.youcloud`, icon from `web/public/icon.svg`. Linux deb/rpm `depends`: `libwebkit2gtk-4.1-0`, `gstreamer1.0-plugins-good`, `gstreamer1.0-plugins-bad`, `gstreamer1.0-libav` (rpm equivalents); Flatpak on `org.gnome.Platform` with `org.freedesktop.Platform.ffmpeg-full`. No AppImage: it would have to carry WebKitGTK + GStreamer, which is exactly where codec support breaks. Windows `webviewInstallMode: downloadBootstrapper`.
- [ ] **Step 2: CI matrix** (`ubuntu-24.04`, `ubuntu-24.04-arm`, `windows-latest`, `macos-latest`): build helper sidecars, `npm ci` in `web/`, `cargo test`, `npm run selftest -- shell bridge ytstream` (Linux under `xvfb-run`), `tauri build`; upload artifacts; tag `desktop-v*` → release (follow `.github/scripts/publish-release.sh`).
- [ ] **Step 3: Verify** on one installed package per OS: launch, selftest `shell` against the installed binary passes. Record installer sizes in the PR (expected low tens of MB; yt-dlp and Deno download on first use, as with the helper today).
- [ ] **Step 4: Commit** `build(desktop): bundles and CI`.

---

## Later phases (each its own plan)

1. **Auto-update**: `tauri-plugin-updater` from GitHub releases. Bundled `web/dist` means service fixes ship only with releases.
2. **OS media controls**: MPRIS / Windows SMTC / macOS Now Playing via the `souvlaki` crate, fed from the site's Media Session through the bridge. Webview integration differs per engine, so it's done natively. Plus tray, close-to-tray while playing, window state.
3. **Offline downloads**: desktop-only; files in app data served by the loopback (`/<token>/local/…`); needs new site UI.
4. **Android-only features** (crossfade, EQ, reverb, AI restore, Listen Together, Cast): Web Audio work in the site, decided per feature.
5. **Helper in Rust**: only if the sidecar's size or startup becomes a problem.
