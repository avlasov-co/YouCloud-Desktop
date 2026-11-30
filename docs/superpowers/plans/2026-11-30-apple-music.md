# Apple Music in YouCloud Desktop — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Apple Music as a fifth service in YouCloud Desktop, alongside SoundCloud, Yandex, YouTube and Spotify: sign in; library, playlists, search, artists and recommendations from Apple Music; songs play on every OS. It must change nothing about the four existing services, the Worker, the extension, Masaki or the Android app.

**Architecture:** Apple Music follows Spotify's model in this codebase (`web/src/lib/services/spotify.ts`). Metadata and the listener's library come from Apple Music, and the audio is matched to YouTube Music, SoundCloud or Yandex by title, artists and duration. That matcher moves out of `spotify.ts` into a shared module, with Spotify's behaviour pinned by a recorded-output test written first. Requests go through the desktop bridge, which adds the Apple developer token so the site never holds it. The listener's Music User Token comes from MusicKit JS's own sign-in, run in an app window. Only the desktop app advertises the `am` capability, so the extension and Masaki never see Apple Music.

**Tech Stack:** Apple Music API (`api.music.apple.com/v1`), MusicKit JS v3 (sign-in only), the existing Tauri 2 / Rust host (`desktop/`), Svelte 5 site (`web/`). Tests: Node `node:assert` scripts (`web/scripts`), `cargo test`, desktop self-tests with fixtures (`desktop/scripts/selftest.sh`).

**Spec:** No separate spec. **Decisions** below are binding.

## Decisions

| # | Decision | Why |
|---|---|---|
| D1 | Apple Music audio is never played from Apple's own streams in this plan. Songs are matched to YouTube Music / SoundCloud / Yandex, as Spotify's are. Nothing here decrypts, extracts or downloads Apple Music audio. | Apple's full tracks are DRM-protected and need FairPlay or Widevine in the webview. WebKitGTK has neither. Real Apple Music playback on macOS is a separate later plan (end of this file). |
| D2 | **Official tokens.** The developer token is a JWT the listener signs with their own Apple Developer Program MusicKit key, given to the app at runtime. The Music User Token comes from MusicKit JS `authorize()` in an app window. | Apple requires a developer token on every Apple Music API request, and a Music User Token for library data. Reusing the web player's built-in token is something Apple has moved against, so it wouldn't stay reliable. |
| D2-alt | **Only if Task 0 shows MusicKit JS sign-in can't complete in the app's webview on the listener's OS:** sign in on music.apple.com in an app window instead. Take `media-user-token` from the cookie store and the page's bearer from its `amp-api.music.apple.com` requests, via the existing `capture.js`. That is the pattern `logins.rs` already uses for Spotify. Task 4b replaces Task 4 then. | A fallback that needs no developer account. It's less stable (D2's reason), so it isn't the default. |
| D3 | All Apple Music requests go through the desktop bridge (`yc_fetch`). The bridge adds `Authorization: Bearer <developer token>`. The site sends `music-user-token` itself. | Same pattern as every other service in the app. The developer token stays in Rust. CORS doesn't matter. |
| D4 | Service id `am`; catalog ids `am:t:<song>`, `am:al:<album>`, `am:a:<artist>`, `am:p:<catalog playlist>`, `am:lp:<library playlist>`, `am:lt:<library song>`. `Track.am = { id: string; catalog: boolean; isrc?: string }`. | Mirrors `sp:` ids and `Track.sp`. Library-only songs (uploads, purchases) have no catalog id and no ISRC. |
| D5 | No database changes. Apple Music stays out of favorites (`supportsFavorite('am') === false`; the table CHECKs `service in ('soundcloud','yandex','youtube','spotify')`). Chat messages have the same CHECK, but only the Android app writes them, so the site needs no guard. `now_playing` publishes `service: 'applemusic'`; that column has no CHECK, and Android falls back to no label (`SocialUi.kt:714` `else -> null`). | Android and the database keep working unchanged. |
| D6 | The matcher moves to `web/src/lib/services/audioMatch.ts`. `spotify.ts` delegates to it with Spotify's exact current options, and a recorded-output test (Task 1) must pass byte-identical before and after. Apple Music adds ISRC as a tie-break, used only when `isrc` is present. | The one refactor that touches an existing service, proven not to change it. |
| D7 | Only the desktop app advertises capability `am`; `appleMusicSupported() = hostCan('am')`. The bridge version stays `0.13.0`. | The extension, Masaki and the plain website never show Apple Music, so nothing changes for them. |

## Global Constraints

- Every existing test stays green after every task: `npm --prefix web run check`, `npm --prefix web run test:regressions`, `npm --prefix web run test:hearing`, `cargo test` in `desktop/src-tauri`, `desktop/scripts/selftest.sh shell bridge logins sc-writes`, `node desktop/scripts/ytstream-test.mjs`.
- No Supabase migration. No change to `web/worker/services.json` or `web/worker/proxy-cases.json` (the Worker never serves Apple Music). No change under `app/` (Android).
- The developer token is never committed and never reaches the page. Rust reads it from env `YOUCLOUD_APPLE_DEVELOPER_TOKEN`, else from the file `apple-music-developer-token` in Tauri's app config dir. Without one, `am` is not advertised.
- The developer token's private key (`.p8`) never ships with the app. Signing is the listener's job (Task 4 adds `desktop/scripts/apple-developer-token.mjs`, which reads the key path from argv and prints a JWT valid for at most 180 days).
- Bridge allowlist additions: exactly `api.music.apple.com` and `authorize.music.apple.com`, plus `amp-api.music.apple.com` only under D2-alt. Profile: `origin`/`referer` `https://music.apple.com`, UA = the existing Chrome UA.
- Apple Music API page size: `limit=100` for library endpoints, `limit=25` for search. Storefront from `GET /v1/me/storefront`; `us` until it is known.
- User-facing copy is Russian in source with English in `web/src/lib/i18n/en.ts`, as for every string in the site. Service name: `Apple Music`; short: `AM`.

## Review Focus

1. **Music User Token expired or revoked** (it lasts months, then 401/403). Expected: the account shows as signed out with a sign-in button, not an empty library. → Task 5 test `expired user token signs out`.
2. **A song not in the listener's storefront, or library-only (no catalog id, no ISRC).** Expected: it still plays by title and artist match; nothing crashes on a missing `isrc`. → Task 5 test `library-only song matches without isrc`.
3. **Huge library (tens of thousands of songs).** Expected: pages of 100 load as you scroll; the app never fetches everything up front. → Task 5 test `library pages by offset`.
4. **No developer token configured.** Expected: Apple Music simply doesn't appear (no `am` capability), and no error toasts. → Task 4 test `no developer token, no capability`.
5. **An Apple Music track reaching favorites or a friend's Android app.** Expected: the like button isn't offered (the database would refuse the row); now-playing shows title and artist with no service label on Android. → Task 3 tests `am not favoritable`, `now playing names it`.

---

### Task 0: Sign-in and API spike (gate for Tasks 4–6)

Needs a person with an Apple ID that has Apple Music, and an Apple Developer Program membership for D2. Run on every OS the listener will use. Linux is mandatory, since WebKitGTK is the riskiest.

**Files:**
- Create: `desktop/spike/apple/` (a throwaway page served by the app's loopback in a debug build, plus `run.md` with the manual steps)
- Create: `docs/desktop/apple-music-matrix.md` (result, kept)

**Interfaces:**
- Produces: the choice of D2 or D2-alt per OS, recorded in the matrix, and confirmation that `on_new_window` → `NewWindowResponse::Allow` completes MusicKit's sign-in popup.

- [ ] **Step 1: Checks**, each `pass|fail` + detail, per OS:
  - `musickit-authorize`: a window loads `https://js-cdn.music.apple.com/musickit/v3/musickit.js`, runs `MusicKit.configure({ developerToken, app: { name: 'YouCloud', build: '0.1.0' } })`, then `authorize()`. With `on_new_window` returning `Allow`, the Apple sign-in popup opens, the person signs in, and a Music User Token string comes back.
  - `api-library`: `GET https://api.music.apple.com/v1/me/library/songs?limit=1` through `reqwest` with both tokens returns 200.
  - `api-storefront`: `GET /v1/me/storefront` returns the account's storefront id (e.g. `es`).
  - `webplayer-signin` (for D2-alt): `https://music.apple.com/` in an app window lets the person sign in; `cookies_for_url` then shows `media-user-token`.
  - `eme` (informational, for the later macOS plan): `navigator.requestMediaKeySystemAccess` for `com.apple.fps.1_0`, `com.apple.fps`, `com.widevine.alpha`.
- [ ] **Step 2: Write** `docs/desktop/apple-music-matrix.md` and record per OS: D2 if `musickit-authorize` and `api-library` pass; D2-alt if only `webplayer-signin` passes; "Apple Music unavailable here" if neither. **Stop and report** if Linux gets neither.
- [ ] **Step 3: Commit** `spike(desktop): apple music sign-in and api matrix`.

### Task 1: Pin Spotify's matching before touching it

**Files:**
- Create: `web/scripts/audio-match-golden-test.mjs`, `web/scripts/fixtures/audio-match-golden.json`
- Modify: `web/package.json` (add to `test:regressions`)

**Interfaces:**
- Consumes: `spotify.ts` `stream(track)` with `youtube`, `soundcloud`, `yandex`, `accounts`, `extension` stubbed, the same way `scripts/artist-follow-test.mjs` stubs modules (`ts.transpileModule` + an import map).
- Produces: `audio-match-golden.json` = `{ cases: { name, track, priority, connected: { yt, sc, ya }, searchResults: {...}, expect: { order: string[], chosen: string } }[] }`.

- [ ] **Step 1: Write the test** with 6 cases taken from `spotify-match-test.mjs`'s inputs: exact YT Music song; remix vs original; SC priority with SC connected; SC priority without SC; only Yandex connected; nothing connected (expect the error text `Подключи YouTube Music, SoundCloud или Яндекс Музыку в Настройках, чтобы слушать треки Spotify`). For each case it records the candidate key order and the stream chosen.
- [ ] **Step 2: Generate** `audio-match-golden.json` from the current code (`GOLDEN_WRITE=1 node scripts/audio-match-golden-test.mjs`), then **run** without the flag → PASS. Check that it can fail: swap `BONUS_YT_SONG` and `BONUS_YT_VIDEO` temporarily → FAIL, then revert.
- [ ] **Step 3: Commit** `test(web): pin spotify audio matching`.

### Task 2: Extract the matcher

**Files:**
- Create: `web/src/lib/services/audioMatch.ts`
- Modify: `web/src/lib/services/spotify.ts` (`buildMatchState`, `getMatchState`, `syntheticTrack`, `stream`, `streamFailed`, `clearAudioCache`, the stored-YT-match cache move out; Spotify-only code stays)
- Test: `web/scripts/audio-match-golden-test.mjs` (unchanged, must stay green), `web/scripts/spotify-match-test.mjs`

**Interfaces:**
- Produces:
  ```ts
  export type MatchOptions = {
    label: string            // 'Spotify' | 'Apple Music': used only in error texts
    noSourcesError: string   // exact text thrown when nothing is connected
    priority: SpotifyAudioPriority
    isrc?: string            // tie-break: a candidate whose ISRC equals it gets +1 within its tier
    cacheKey: string         // the track id the stored YouTube match is remembered under
  }
  export function findAudio(track: Track, opts: MatchOptions): Promise<Stream>
  export function findAudioFailed(track: Track, cacheKey: string): boolean
  export function clearMatchCache(): void
  ```
  `spotify.stream(track)` = `findAudio(track, { label: 'Spotify', noSourcesError: tr('Подключи YouTube Music, SoundCloud или Яндекс Музыку в Настройках, чтобы слушать треки Spotify'), priority: getSpotifyAudioPriority(), cacheKey: track.id })`.
- [ ] **Step 1:** Move the code; Spotify delegates. **Run** `node scripts/audio-match-golden-test.mjs && node scripts/spotify-match-test.mjs && npm run check` → PASS, golden unchanged.
- [ ] **Step 2: Write the failing test** `isrc tie-break` in `audio-match-golden-test.mjs`: two YT candidates in the same tier with equal scores; with `isrc` matching the second, the second is chosen. Spotify cases have no `isrc`, so their output doesn't move. **Run** → FAIL. **Implement** → PASS.
- [ ] **Step 3: Commit** `refactor(web): shared audio matcher, spotify unchanged`.

### Task 3: `am` in the catalog, with the shared-data guards

**Files:**
- Modify: `web/src/lib/catalog.ts` (`Service`, `SERVICES`, id prefix parsing at :158, `Track.am`), `web/src/lib/social.svelte.ts:254` (`SERVICE_NAMES.am = 'applemusic'`), `web/src/lib/favorites.svelte.ts` (unchanged maps; the test proves it), plus every `Record<Service, …>` that `npm run check` flags.
- Test: `web/scripts/apple-music-catalog-test.mjs` (new; add to `test:regressions`)

**Interfaces:**
- Produces: `Service = 'sc' | 'ya' | 'yt' | 'sp' | 'am'`; `serviceOfId('am:t:1') === 'am'`; `Track.am`.

- [ ] **Step 1: Write failing tests:** `am parses` (`am:t:`, `am:lt:`, `am:al:`, `am:a:`, `am:p:`, `am:lp:` → `'am'`); `am not favoritable` (`supportsFavorite('am') === false`); `now playing names it` (a snapshot of an `am` track has `service === 'applemusic'`). **Run** → FAIL.
- [ ] **Step 2: Implement.** Add `'am'` to the union and to `SERVICES` (`{ id: 'am', name: 'Apple Music', short: 'AM' }`). Follow `npm run check` errors to every exhaustive map. For each, Apple Music gets the same treatment as Spotify, except where favorites would write it (D5). **Run** the new test plus the full Global Constraints suite → PASS.
- [ ] **Step 3: Commit** `feat(web): apple music in the catalog, kept out of favorites`.

### Task 4: Desktop — developer token, bridge, sign-in (D2)

*(Task 4b replaces this task where Task 0 chose D2-alt.)*

**Files:**
- Create: `desktop/src-tauri/src/apple_music.rs`, `desktop/scripts/apple-developer-token.mjs`
- Modify: `desktop/src-tauri/src/bridge.rs` (allowlist + profile + `Authorization` for Apple hosts; capability `am` when a token exists), `desktop/src-tauri/src/logins.rs` (`am-login`, `am-token` calls; `Services.am_auth`), `desktop/src-tauri/src/loopback.rs` (one static route: `GET /<token>/am/auth` → the sign-in page), `desktop/src-tauri/src/selftest.rs` (fixture: a fake MusicKit page and API)
- Test: `desktop/src-tauri/tests/apple_music.rs`, `desktop/selftest/apple-music.js`, `desktop/scripts/apple-developer-token-test.mjs`

**Interfaces:**
- Produces (Rust): `apple_music::developer_token(app: &AppHandle) -> Option<String>` (env first, then the config-dir file; trimmed; must look like a JWT, i.e. three base64url parts, else None); `bridge::CAPABILITIES` becomes computed: the existing three, plus `am` when `developer_token` is Some.
- Produces (calls): `am-login` → opens window `login-am` on `<loopback>/am/auth`. That page loads MusicKit JS v3, configures it with the developer token (injected by Rust into the page, never into the main window), calls `authorize()`, and stores the result in `window.__ycAm`. Rust polls it as `captured()` does, then emits `yc:token { kind: 'am-token', token }` and closes the window. `on_new_window` on `login-am` returns `NewWindowResponse::Allow`, so Apple's popup can open. `am-token` → whether a sign-in happened this session (bool).
- Produces (script): `node apple-developer-token.mjs --key AuthKey_XXXX.p8 --key-id XXXX --team-id YYYY [--days 180]` prints an ES256 JWT with `iss=team`, `iat=now`, `exp=now+days`, header `kid`. `--days > 180` is refused.

- [ ] **Step 1: Write failing tests.**
  - `apple_music.rs`: `no developer token, no capability` (env unset, no file → CAPABILITIES has no `am`); `a token from env adds am`; `a non-JWT token is ignored`; `build_request` to `https://api.music.apple.com/v1/me/library/songs` carries `authorization: Bearer <dev>`, `origin: https://music.apple.com`, and passes the site's `music-user-token`; `https://api.music.apple.com:444/` and `https://evil.com/` are refused; existing `bridge_request` tests unchanged.
  - `apple-developer-token-test.mjs`: with a generated P-256 test key, the JWT verifies with the public key; `kid`/`iss` match; `exp - iat === 180*86400`; `--days 181` exits non-zero.
  - Self-test `apple-music.js` with fixtures (the fixture `am/auth` page fakes `MusicKit` with `authorize()` resolving `'MUT'`): `am-login` → `am-token` message `token === 'MUT'`; window `login-am` closes; hello `capabilities` includes `am` only when `YOUCLOUD_APPLE_DEVELOPER_TOKEN` is set.
- [ ] **Step 2: Run** → FAIL. **Implement.** **Run** these tests plus the Global Constraints suite → PASS.
- [ ] **Step 3: Manual pass** on the listener's machine with a real token and Apple ID: sign in, then `GET /v1/me/storefront` through the site's bridge fetch returns the storefront. Record the result in the PR.
- [ ] **Step 4: Commit** `feat(desktop): apple music developer token, bridge and sign-in`.

### Task 4b (D2-alt only): sign-in through music.apple.com

Same files, tests and interfaces as Task 4, with these differences. `am-login` opens `https://music.apple.com/login` with `capture.js` configured as `capture_am: ['https://amp-api.music.apple.com/']`. The developer token is the captured bearer (memory only, like Spotify's session). The Music User Token is the `media-user-token` cookie. The allowlist adds `amp-api.music.apple.com`. Fixtures: a page that sets `media-user-token` and calls `/amp-api/` with `authorization: Bearer DEV`. No developer-token script.

### Task 5: The Apple Music service module

**Files:**
- Create: `web/src/lib/services/applemusic.ts`
- Modify: `web/src/lib/accounts.svelte.ts` (`AmAccount { token: string; storefront: string; name?: string }`, `setAppleMusic`), `web/src/lib/extension.ts` (`appleMusicSupported = () => hostCan('am')`), `web/src/lib/live.ts` (dispatch `svc === 'am'` beside each `'sp'` branch: :57, :104, :113, :170, :203, :223, :256, :263, :270), `web/src/lib/login.ts` (link resolution for `music.apple.com/<sf>/{song|album|playlist|artist}/…`)
- Test: `web/scripts/apple-music-test.mjs` (stubs `extensionFetch` with recorded Apple Music API JSON in `web/scripts/fixtures/apple-music/*.json`)

**Interfaces:**
- Consumes: `findAudio` (Task 2); `Track.am`, ids (Task 3); the `am-login`/`am-token` calls (Task 4).
- Produces: the same surface `spotify.ts` gives `live.ts`: `home`, `loadSet`, `loadArtist`, `search`, `library`, `resolve`, `stream`, `streamFailed`, `related`, `account`, `checkSession`. `stream(t)` = `findAudio(t, { label: 'Apple Music', noSourcesError: tr('Подключи YouTube Music, SoundCloud или Яндекс Музыку в Настройках, чтобы слушать треки Apple Music'), priority: getSpotifyAudioPriority(), isrc: t.am?.isrc, cacheKey: t.id })`.

- [ ] **Step 1: Write failing tests** against fixtures:
  - `library pages by offset`: `library()` asks `/v1/me/library/songs?limit=100&offset=0`, and on the next page `offset=100`, never more than one page per call.
  - `library-only song matches without isrc`: a `library-songs` item with no `playParams.catalogId` becomes `am:lt:<id>`, `am.catalog === false`, no `isrc`; `stream` calls `findAudio` with `isrc: undefined`.
  - `catalog song carries isrc and duration`: `durationInMillis` → `duration` (s), `isrc` copied.
  - `storefront first`: the first call is `/v1/me/storefront`; catalog paths use its id.
  - `expired user token signs out`: a 401 or 403 on any `/v1/me/` call clears `accounts.am` and throws the existing "signed out" error kind used by Spotify's `checkSession`.
  - `resolve links`: `https://music.apple.com/es/album/x/123?i=456` → song `456`; `/playlist/x/pl.abc` → set `am:p:pl.abc`; `/artist/x/789` → `am:a:789`.
  - `search`: `/v1/catalog/{sf}/search?term=…&types=songs,albums,artists,playlists&limit=25`.
  - `home`: sections from `/v1/me/recommendations` and `/v1/me/recent/played`.
- [ ] **Step 2: Run** → FAIL. **Implement.** **Run** the new tests plus the Global Constraints suite → PASS.
- [ ] **Step 3: Commit** `feat(web): apple music library, search and playback by match`.

### Task 6: Interface and end-to-end check

**Files:**
- Modify: `web/src/pages/Settings.svelte` (account card when `appleMusicSupported()`: sign in / out), `web/src/components/SidePanel.svelte`, `web/src/App.svelte` (route to home), `web/src/lib/i18n/en.ts`
- Create: `web/src/pages/HomeAppleMusic.svelte` (from `HomeSpotify.svelte`'s structure)
- Test: `desktop/selftest/apple-music.js` (extend), `desktop/src-tauri/src/selftest.rs` (fixture API answering `/v1/me/storefront`, `/v1/me/library/songs`)

- [ ] **Step 1: Extend the self-test:** with fixtures, Settings shows the Apple Music card; after `am-login`, the library page lists the fixture's two songs; the like button is absent on them; with `YOUCLOUD_APPLE_DEVELOPER_TOKEN` unset, there is no Apple Music card and the side panel has no entry. **Run** → FAIL. **Implement** → PASS.
- [ ] **Step 2: Manual pass** with a real account: sign in, open the library, play three songs (one catalog, one library-only, one from search), restart the app and confirm it's still signed in. Record in the PR.
- [ ] **Step 3: Commit** `feat(web): apple music in settings, side panel and home`.

---

## Later plan, not this one: real Apple Music audio on macOS

Only worth starting if Task 0's `eme` row shows FairPlay in the app's WKWebView, or the listener wants native playback badly enough to sign the app. Either way the site's player needs a "foreign player" mode: today it owns an `<audio>` element. Two routes:
- **MusicKit JS playback in WKWebView.** Reports conflict: FairPlay EME is known to be missing in Mac Catalyst WKWebView, and Apple Music's own web player is reported not to work in WKWebView or Electron. Task 0 measures it.
- **Native MusicKit `ApplicationMusicPlayer` via a Swift sidecar or Tauri plugin.** Apple has brought it to the Mac, but it needs a signed app with the MusicKit app service, and a Tauri developer hit permission errors in the sandbox.

Either way, the wave, EQ and anything else that reads the audio won't work on those tracks.
