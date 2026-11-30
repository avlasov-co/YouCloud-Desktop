# Service Streaming Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Spotify and Apple Music tracks play from the listener's own subscription, through each service's official player, inside the existing YouCloud player; everything built earlier (Apple Music browsing and sign-in, local files, the Windows console fix) stays intact and gets verified on Windows and macOS.

**Architecture:** The official players (Spotify Web Playback SDK, MusicKit JS) need a webview that can decrypt DRM, so each runs in an *engine page* served by the app's loopback (`/<token>/engine`, a secure context) and shown as a hidden `<iframe allow="encrypted-media; autoplay">` in the main window. The iframe exists only while a Spotify or Apple track plays and is removed after 60 s idle. The player gets an `EngineAudio` adapter with the `<audio>` surface it already uses, so queue, controls, media keys and now-playing keep working unchanged. Anything an engine can't play (Linux webview, no credentials, free Spotify, library-only Apple songs) falls back to today's match-based playback.

**Tech Stack:** Rust (Tauri 2, axum loopback), Svelte 5 / TypeScript, Spotify Web Playback SDK, MusicKit JS v3. No new Rust or npm dependencies.

**Spec:** the user's messages of 2026-11-30: 22:59 ("I need to have Lossless … for Apple Music"), 23:01 ("it needs to stream from THAT app/service"), 23:03 ("plan what you have to do to have this app working with everything we have planned before"), plus the earlier asks: Apple Music (three sign-in routes), Harmonoid-inspired local files, the Windows console fix, Windows and macOS builds working, a private GitHub repo after a local run.

## Global Constraints

- No Electron, Flutter or new runtime. The engine runs in the system webview that is already there.
- No DRM circumvention: audio is decoded only by the official SDKs inside a webview's own CDM. Never decrypt, capture or re-encode a service stream.
- Apple Music lossless is **not delivered**: Apple states MusicKit JS "playback of music with Lossless or Hi-Res Lossless quality is not currently supported". The UI claims no bitrate or lossless badge for engine playback.
- Memory: no engine iframe, SDK script or extra Tauri window exists at startup or after 60 s idle (`ENGINE_IDLE_MS = 60_000`). One engine at a time; switching service replaces the iframe.
- Credentials: the listener's own. Spotify client ID is a setting; Spotify tokens, the Apple developer token and the music user token stay in Rust and reach only the engine page, never the site's storage. Refresh token file `spotify-refresh-token` in the config dir, mode 0600 on Unix.
- Spotify auth is PKCE with a loopback redirect `http://127.0.0.1:<port>/<token>/sp/callback`. Spotify allows a dynamic loopback port when the registered URI has none: the user registers `http://127.0.0.1/…` without a port. `localhost` is refused by Spotify.
- Spotify development mode: up to 5 allowlisted users and the app owner must have Premium. Premium is required for the Web Playback SDK; mobile-only plans are excluded.
- Existing behavior unchanged when no engine is available: all current self-tests (67), cargo tests (43) and web regressions stay green after every task.
- Capability `engine` added to `CAPABILITIES`; `selftest/bridge.js` pin updated in the same task.
- Branch `streaming` is cut from `local-music`. No merge, push or repo creation without the user's say-so.

## Review Focus

- A machine whose webview has no DRM (Linux): engine reports `drm:false`, playback falls back to match with one toast, no retry loop.
- Spotify free account or mobile-only plan (`account_error`): fall back, name the reason in Settings, do not keep re-initialising the SDK.
- Spotify token expiry mid-track and a revoked refresh token: SDK asks for a token again; a failed refresh shows "reconnect", playback stops cleanly.
- Apple library-only/uploaded songs (`i.` ids) and regional unavailability: fall back to match for that track only.
- Two rapid track changes, seek during buffering, pause for 90 s (iframe torn down, resume re-creates and seeks to the saved position).
- Engine iframe never receives page-visible tokens in its URL; the `<token>` path segment is the per-launch loopback token only.

---

### Task 1: Engine page, protocol and loopback route (Rust)

**Files:** Create `desktop/src-tauri/src/engine.rs`; Modify `src/loopback.rs` (route `/engine`), `src/bridge.rs` (capability, `engine-*` calls), `src/app.rs`, `build.rs`, `capabilities/main.json`, `desktop/selftest/bridge.js` (capabilities pin gains `'engine'`); Test `desktop/src-tauri/tests/engine.rs`.

**Interfaces — Produces:**
- `pub const ENGINE_PAGE: &str`: self-contained HTML. Loads `https://sdk.scdn.co/spotify-player.js` or `https://js-cdn.music.apple.com/musickit/v3/musickit.js` only when told `init` for that service.
- postMessage protocol, `yc:'engine'` host→engine: `{op:'init', service:'sp'|'am', clientName}`, `{op:'load', id, startMs, volume}`, `{op:'play'|'pause'|'stop'}`, `{op:'seek', ms}`, `{op:'volume', v}`, `{op:'reply', ask, value}`. Engine→host `yc:'engine-ev'`: `{ev:'ready'}`, `{ev:'drm', ok:boolean, keySystems:string[]}`, `{ev:'state', playing, buffering, positionMs, durationMs}`, `{ev:'ended'}`, `{ev:'error', code, message, fatal}`, `{ev:'ask', ask:'token'|'developer-token'|'user-token', id}`.
- `pub fn engine_url(base: &str) -> String` → `{base}/engine`.
- Page is served with `Permissions-Policy: encrypted-media=(self), autoplay=(self)`; the route refuses requests without the per-launch token (404, like `/am/auth`).

- [ ] **Step 1: Write the failing tests** in `tests/engine.rs`: `engine_page_served_only_with_token`, `engine_page_declares_protocol_ops` (asserts every op/ev name above appears), `engine_page_loads_no_vendor_script_until_init` (no `sdk.scdn.co`/`musickit` `<script src>` in the static HTML; loaded dynamically).
- [ ] **Step 2:** `cargo test --test engine` → FAIL (module missing).
- [ ] **Step 3: Implement** `engine.rs` and the loopback route, mirroring how `AUTH_PAGE` is served (loopback.rs ~line 101).
- [ ] **Step 4:** `cargo test --test engine` → PASS; `cargo test` → 43 + new, all green.
- [ ] **Step 5: Commit** `feat(desktop): engine page and protocol`.

### Task 2: `EngineAudio` adapter and engine host (web)

**Files:** Create `web/src/lib/engine.ts`; Test `web/scripts/engine-test.mjs` (added to `test:regressions`), `web/scripts/fixtures/engine-page.html` (fake engine speaking the protocol).

**Interfaces — Produces:**
- `export class EngineAudio extends EventTarget` with the members `state.svelte.ts` uses on `HTMLAudioElement`. First step of the task: `grep` the player for every member and event it touches (known: `play()`, `pause()`, `currentTime` get/set, `duration`, `paused`, `ended`, `seeking`, `readyState`, `volume`, `playbackRate`, `preload`, events `play playing waiting pause ended error timeupdate durationchange seeked loadedmetadata`) and implement exactly that set.
- `export function engineHost(): { mount(service: 'sp'|'am'): Promise<EngineAudio>; unmount(): void; drm(): Promise<boolean> }`: creates the iframe (`allow="encrypted-media; autoplay"`, default style: 1×1 px, positioned offscreen, `opacity:0`, never `display:none` (some SDKs need layout); Task 7's check may change the default), tears it down on `unmount()` and after `ENGINE_IDLE_MS` without `playing`.
- `export const ENGINE_IDLE_MS = 60_000` (overridable by `window.__ycEngineIdleMs` for tests).

- [ ] **Step 1: Failing tests** in `engine-test.mjs` against the fixture page: `engine_audio_play_pause_events`, `engine_audio_seek_sets_currentTime_after_state`, `engine_audio_ended_event`, `engine_audio_error_is_fatal_event`, `host_creates_no_iframe_until_mount`, `host_removes_iframe_after_idle`, `host_replaces_iframe_when_service_changes`, `host_one_iframe_at_a_time`.
- [ ] **Step 2:** `npm run test:regressions` → new tests FAIL (module missing), all others pass.
- [ ] **Step 3: Implement** `engine.ts`.
- [ ] **Step 4:** `npm run check` and `npm run test:regressions` → PASS.
- [ ] **Step 5: Commit** `feat(web): engine audio adapter and host`.

### Task 3: Player integration and fallback

**Files:** Modify `web/src/lib/live.ts` (`Stream`), `web/src/lib/state.svelte.ts` (`sound()`, `attach()`, preloading), `web/src/lib/services/spotify.ts`, `applemusic.ts`; Test `web/scripts/engine-player-test.mjs`.

**Interfaces — Consumes:** Task 2's `engineHost`, `EngineAudio`. **Produces:** `Stream` gains `engine?: { service: 'sp' | 'am'; id: string }` (`url: ''`, `hls: false`); `export function engineWanted(t: Track): boolean` in `engine.ts` (true when the service's engine is configured, supported and not marked failed this session).

- [ ] **Step 1: Failing tests:** `engine_stream_chosen_when_configured`, `match_stream_when_engine_unavailable`, `engine_fatal_error_falls_back_once_with_toast`, `engine_failure_not_retried_this_session`, `engine_tracks_are_not_preloaded`, `queue_next_works_across_engine_and_audio` (Spotify engine track → local file track → YouTube track), `pause_90s_then_resume_restores_position`.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement.** `spotify.stream`/`applemusic.stream` return the engine stream when `engineWanted`, else the existing `findAudio`. `streamFailed` for an engine track marks the engine failed for the service and returns true (so the next try is the match path). The player swaps its `audio` for the `EngineAudio` for that track and back for others.
- [ ] **Step 4:** `npm run check`, `npm run test:regressions`, `desktop/scripts/selftest.sh shell bridge logins apple-music local-music` → all PASS.
- [ ] **Step 5: Commit** `feat(web): play Spotify and Apple Music through their engines, match as fallback`.

### Task 4: Spotify official playback

**Files:** Modify `desktop/src-tauri/src/engine.rs` (PKCE + token calls), `bridge.rs` (`sp-sdk-connect`, `sp-sdk-token`, `sp-sdk-status`, `sp-sdk-forget`), `logins.rs` (reuse `open`/`close` for the consent window), `loopback.rs` (`/sp/callback`); Modify `web/src/lib/login.ts`, `extension.ts`, `services/spotify.ts`; Test `tests/engine.rs`, `desktop/selftest/engine.js`.

**Interfaces — Produces (Rust):** `pub fn pkce_pair() -> (String /*verifier*/, String /*challenge S256*/)`; `pub fn authorize_url(client_id: &str, redirect: &str, challenge: &str, state: &str) -> Url` (scopes `streaming user-read-email user-read-private user-modify-playback-state user-read-playback-state`); `pub async fn exchange(code, verifier, client_id, redirect, token_url: &Url) -> Result<Tokens, String>`; `pub async fn refresh(refresh_token, client_id, token_url) -> Result<Tokens, String>`; `pub struct Tokens { access: String, refresh: Option<String>, expires_at_ms: u64 }`. Calls answer: `sp-sdk-token` → `{token, expiresAt}`; `sp-sdk-status` → `{configured, connected, premium: bool|null}`.
**Consumes:** the Task 1 protocol's `ask:'token'`. Engine page: `Spotify.Player({ getOAuthToken })`, `ready` → device id, `PUT /v1/me/player/play?device_id=` with `{uris:["spotify:track:<id>"], position_ms}` through the relay (Spotify API hosts are already allowed).

- [ ] **Step 1: Failing tests:** Rust `pkce_challenge_matches_rfc7636_vector`, `authorize_url_has_loopback_redirect_without_localhost`, `exchange_sends_verifier_and_client_id_only` (fixture token server), `refresh_keeps_old_refresh_token_when_none_returned`, `callback_rejects_wrong_state`, `refresh_token_file_is_0600`; self-test `sp-engine-connect`, `sp-engine-token-refreshes`, `sp-engine-play-on-fixture` against fixture endpoints `/spauth/authorize`, `/spauth/api/token`, `/spapi/v1/me/player/play`.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement.** Consent window = visible `login-sp-engine`, closed on callback (the existing close assertion style).
- [ ] **Step 4:** `cargo test` and `desktop/scripts/selftest.sh engine logins` → PASS.
- [ ] **Step 5: Commit** `feat(desktop): Spotify Web Playback SDK engine with PKCE sign-in`.

### Task 5: Apple Music official playback

**Files:** Modify `engine.rs` (developer token and music-user-token handed to the engine), `apple_music.rs` (reuse `developer_token()` and the stored music user token), `bridge.rs` (`am-engine-config` → `{developerToken, musicUserToken}` answered only to the engine origin), `services/applemusic.ts`; Test `desktop/selftest/engine.js`, `web/scripts/engine-player-test.mjs`.

**Interfaces — Consumes:** `apple_music::developer_token`, `valid_user_token`, `is_developer_token`. Engine page: `MusicKit.configure({developerToken, app})`, `music.musicUserToken = …`, `setQueue({ song: id })`, `play()`; events mapped to the protocol. Library-only ids (`i.…`) → engine `error` `{code:'unsupported-id', fatal:true}` → per-track fallback.

- [ ] **Step 1: Failing tests:** `am_engine_config_only_to_engine_origin`, `am_engine_needs_developer_token` (no token → `engineWanted` false, match path), `am_engine_plays_catalog_id_on_fixture`, `am_library_only_id_falls_back_for_that_track_only`.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** `desktop/scripts/selftest.sh engine apple-music`, `npm run test:regressions` → PASS (the Apple Music self-test and regressions from branch `apple-music` stay green).
- [ ] **Step 5: Commit** `feat: Apple Music official playback through MusicKit JS`.

### Task 6: Settings, copy and the "no service connected" message

**Files:** Modify `web/src/pages/Settings.svelte` (Spotify card: client ID field, Connect, Premium status; Apple card: developer-token status; the `spotifyPriorityHint` no longer says "no playback service" when an engine is connected), `web/src/lib/i18n/en.ts`, `web/src/lib/accounts.svelte.ts`; Test `web/scripts/engine-settings-test.mjs`, screenshots under Xvfb.

- [ ] **Step 1: Failing tests:** `hint_not_shown_when_spotify_engine_connected`, `hint_shown_when_nothing_can_play`, `client_id_saved_through_host_not_localstorage`, `every_new_string_has_english`.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement; take Xvfb screenshots in ru and en and look at them. **Step 4:** `npm run check`, `npm run test:regressions`. **Step 5: Commit** `feat(web): engine settings and connection hints`.

### Task 7: DRM check (ships in the build; the proof only you can run)

**Files:** Modify `engine.ts`, `Settings.svelte`, `engine.rs` (`ev:'drm'`); Test `web/scripts/engine-test.mjs`.

**Produces:** a Settings button "Проверить воспроизведение / Check playback" that mounts a bare engine page and reports, per key system (`com.widevine.alpha`, `com.apple.fps.3_0`, `com.microsoft.playready`), whether `requestMediaKeySystemAccess` succeeds, and whether an iframe hidden with each of `display:none`, offscreen and `opacity:0` lets the SDK reach `ready`. The result decides the iframe hiding style in Task 2.

- [ ] **Step 1: Failing tests:** `drm_check_reports_each_key_system`, `drm_check_marks_engine_unsupported_when_none`. **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS. **Step 5: Commit** `feat: playback check`.

### Task 8: Memory and performance guard

**Files:** Create `desktop/selftest/engine-memory.js`; Modify `scripts/selftest.sh` if a name list is kept there.

- [ ] **Step 1: Failing tests (self-test, fixture engine):** `no_engine_frame_at_startup`, `frame_created_on_first_engine_play`, `frame_removed_after_idle` (idle shortened by `__ycEngineIdleMs`), `no_extra_tauri_windows_ever` (window list equals the main window plus transient login windows), `rss_after_teardown_within_20mb_of_start` (Linux `/proc` RSS of the process tree; a recorded number, the 20 MB bound is a first guess to tighten from the first run).
- [ ] **Step 2:** FAIL before Task 2/3 behavior is wired; **Step 3:** adjust only if a real leak shows; **Step 4:** PASS; **Step 5: Commit** `test(desktop): engine memory guard`.

### Task 9: Close the earlier open items

**Files:** Modify `web/src/lib/state.svelte.ts` (restore: drop stale local cover URLs), `desktop/src-tauri/src/local_music.rs` (`truncated: bool` in `lo-library`), `web/src/pages/Settings.svelte` (notice when truncated), `web/src/lib/presence.svelte.ts` (no local file titles in listening-share), `web/src/lib/services/local.ts` (macOS: unplayable `ogg/opus` shown with a reason); Test: `tests/local_music.rs`, `web/scripts/local-music-test.mjs`.

- [ ] **Step 1: Failing tests:** `scan_reports_truncation_over_max_files`, `restored_queue_drops_stale_local_cover`, `presence_hides_local_titles`, `local_ogg_flagged_on_macos`. **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS. **Step 5: Commit** `fix: stale local covers, silent truncation, presence leak, macOS ogg note`.

### Task 10: Full verification and CI for Windows and macOS

**Files:** Modify `.github/workflows/build-desktop.yml` (macOS job runs `cargo test` and the engine self-test where a display exists; the Windows "no console windows" step already exists); `desktop/README.md` (what to register: Spotify client ID with redirect `http://127.0.0.1`; Apple developer token script usage).

- [ ] **Step 1:** full local suites: `cargo test`, `desktop/scripts/selftest.sh shell bridge logins sc-writes close apple-music local-music engine engine-memory`, `npm run check`, `npm run test:regressions`, Go helper tests. Expected: all green, counts recorded.
- [ ] **Step 2:** whole-branch self-review against this plan's Review Focus (no reviewer subagent; recorded in the ledger).
- [ ] **Step 3: Handoff, needs the user (not doable here):** (a) create the private GitHub repo and say push → CI builds Windows and macOS installers and runs the console-window check on the installed Windows build; (b) on the user's Windows machine: Settings → Check playback; connect Spotify (client ID); play one Spotify and one Apple track; restart and confirm still connected. Their results decide whether the engines are live or fall back on their machine.
- [ ] **Step 4: Commit** `ci: engine checks; docs: provider setup`.

### Task 11 (optional, only on the user's yes): lossless for the user's own FLAC/ALAC files

Decode in Rust with `symphonia` (MPL-2.0, dependency only) and stream PCM WAV from the loopback so ALAC/FLAC play regardless of the webview's codecs. New dependency and licence note: needs approval; not part of the default run.

---

## Rulings made while planning

- Engine = hidden iframe on the loopback, not a second window or the main origin: loopback is a secure context everywhere, an iframe is lighter than a window, `postMessage` matches the existing bridge. Cost if wrong: if a webview refuses DRM in an iframe, Task 7's check shows it and the engine falls back to match.
- Build the engines even if the DRM check later fails on some machine: fallback keeps today's behavior. Cost if wrong: some code that is dead on Linux.
- Spotify uses the listener's own client ID (PKCE). The existing `sp_dc` web-player token is not reused for the SDK. Cost if wrong: one-time registration step for the user.
- Apple official playback requires a developer token (already supported); without one Apple Music stays on match playback. Cost if wrong: Apple Music users without a developer account don't get service playback.
- Apple lossless is a non-goal; no quality label shown.
- Task 9 (earlier deferred minors) is in the default run; Task 11 is not.
