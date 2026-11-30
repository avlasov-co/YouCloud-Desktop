# Local Music Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Play the listener's own music files in YouCloud Desktop as one more source beside the streaming services, in the same player and pages.

**Architecture:** A Rust library index (`local_music.rs`) scans folders the listener adds, reads tags with `lofty`, keeps a cache keyed by path + mtime + size, and serves audio and covers from the app's loopback by opaque id with Range support. The site gets a `lo` service (`services/local.ts`) that maps the index into the catalog and plays `proxyBase()/lo/<id>` in the existing `<audio>` player.

**Tech Stack:** Rust (Tauri 2, axum loopback, lofty 0.25), Svelte 5 / TypeScript.

**Spec:** the user's request of 2026-11-30 14:53 (this conversation): Harmonoid-inspired local playback, existing UI/player reused, lightweight Rust/Tauri, licensing checked first. Harmonoid is PolyForm Strict 1.0.0: no code reused; its feature list (library + tag reader, fallback folder covers, multiple artists) is the inspiration only.

## Global Constraints

- No Harmonoid code, no Flutter/Electron, no new runtime. New Rust dependency: `lofty` (MIT OR Apache-2.0) only. No dialog plugin (it downgraded wry 0.58 → 0.57).
- Apple Music work (branch `apple-music`) untouched in behavior; all its tests stay green.
- The site never gets a file path to fetch: only ids `lo:t:<16 hex>` (FNV-1a 64 of the path). The loopback serves only indexed files of audio extensions: `mp3 m4a aac flac wav ogg oga opus`.
- Capability `local`; host-only (shown where `hostCan('local')`).
- Folder config `local-music.json` and cache `local-library.json` in the app config dir (in a self-test: `YOUCLOUD_PROFILE`).
- Adding a folder by typed path is checked: existing directory, absolute, not a filesystem root.
- Local tracks: not likeable, not favoritable (the Supabase CHECK refuses `lo`), now-playing service name `local`.

## Review Focus

- Huge folders: scan is off the UI thread, depth ≤ 12, hidden dirs and symlinks skipped, at most 50 000 files.
- Files changed/removed between scan and play: 404 from the loopback, the player's usual error.
- Range edge cases: open-ended `bytes=N-`, suffix `bytes=-N`, out-of-range → 416.
- Tag-less files: title from the file name, artist/album empty → "Неизвестный исполнитель"/folder name.
- Non-ASCII paths (Cyrillic) hash and serve correctly.

---

### Task 1: The library index (Rust)

**Files:** Create `src/local_music.rs`; Test `tests/local_music.rs`.

**Produces:** `pub fn track_id(path: &Path) -> String`; `pub struct LocalTrack { id, path: PathBuf, title, artists: Vec<String>, album, album_artist, track_no: Option<u32>, disc_no, year, duration_ms: u64, art: Art, mtime, size }` (`Art::{None, Embedded, File(PathBuf)}`); `pub fn scan(folders: &[PathBuf], cache: &HashMap<PathBuf, LocalTrack>) -> Vec<LocalTrack>`; `pub fn parse_range(header: &str, len: u64) -> Result<(u64, u64), ()>`; `pub fn valid_folder(p: &Path) -> Result<PathBuf, String>`.

- [ ] Tests (WAV files written by the test, tagged with lofty): finds audio, skips other files and hidden dirs; reads title/artist/album/track/duration; tag-less → title from file name; multiple artists split on `; `/` / `/`feat.` only where the tag holds several values; ids stable and different per path, Cyrillic path ok; cache reuse — an unchanged file is not re-read (cache entry with a marker title is kept); folder cover fallback (`cover.jpg`, `folder.jpg`, `front.png`); `parse_range` cases incl. 416; `valid_folder` refuses relative, missing, root.
- [ ] Implement; `cargo test --test local_music` green; commit `feat(desktop): local music library index`.

### Task 2: Serving, calls and capability (Rust)

**Files:** Modify `src/loopback.rs` (`/<token>/lo/<id>`, `/<token>/lo-art/<id>`), `src/bridge.rs` (`CAPABILITIES` + `local`, `yc_call` → `local_music::call`), `src/app.rs` (`AppState.local`), `src/selftest.rs` (`selftest_local_fixture` writes two tagged WAVs + `cover.jpg` into a temp dir, returns its path), `build.rs`, `capabilities/main.json`, `selftest/bridge.js` (capability pin). Test: `desktop/selftest/local-music.js`.

Calls: `lo-folders` → `{ folders: string[], suggested: string|null }` (suggested = audio_dir if not added); `lo-add-folder {path}` → validated, saved, rescanned → `{ count }`; `lo-remove-folder {path}`; `lo-scan` → `{ count }`; `lo-library` → `{ tracks: [{ id, title, artists, album, albumArtist, trackNo, discNo, year, duration, art: bool }] }`.

- [ ] Self-test: add the fixture folder, library lists 2 tracks with tags, `GET /lo/<id>` with `Range: bytes=0-99` → 206, 100 bytes, `audio/wav`; unknown id → 404; art → 200 image/jpeg; an `<audio>` element plays the track (`playing` fires, `currentTime > 0`); removing the folder empties the library.
- [ ] Implement; run with all existing suites; commit `feat(desktop): local music from the loopback`.

### Task 3: The `lo` service (web)

**Files:** `web/src/lib/catalog.ts` (`'lo'`, `LOCAL`, `ALL_SERVICES`, `serviceOf`, `likeable`), `web/src/lib/services/local.ts`, `web/src/lib/live.ts`, `web/src/lib/extension.ts` (`localSupported`), `web/src/lib/social.svelte.ts` (`lo → 'local'`), exhaustive maps (`mock.ts`, `ServiceGlyph`, `ConnectionCheck`, `Settings` hints, `SidePanel`/`Friends` name maps). Test `web/scripts/local-music-test.mjs` in `test:regressions`.

`local.ts`: `library()` → liked `lo:all` (every track, sorted artist/album/disc/track), playlists = albums `lo:al:<hash of albumArtist|album>`; `home()` → "Недавно добавленные" (tracks by mtime, 24) + albums shelf; `loadSet`, `loadArtist('lo:a:<name>')`, `search(q)` (case/diacritics-insensitive over title/artist/album), `stream(t)` → `{ url: proxyBase() + '/lo/' + id, hls: false }`, covers `proxyBase() + '/lo-art/' + id`.

- [ ] Test the mapping, grouping, search, stream URL; implement; check + regressions green; commit `feat(web): local music service`.

### Task 4: Interface

**Files:** `Settings.svelte` (card: folders, add Music folder, add by path, remove, rescan), `shownServices.svelte.ts` (+ `LOCAL` when `localSupported()`), `pages/HomeLocal.svelte`, `App.svelte`, `en.ts`. Test: extend `desktop/selftest/local-music.js` (UI: Settings card lists the folder; the «Мои файлы» tab exists; the library set lists both titles; playing from it sets the audio element's src to the loopback and it plays).

- [ ] Extend the self-test → FAIL on the old site build; implement; build site + app; PASS; full suites; commit `feat(web): local music in settings, service switch and home`.
