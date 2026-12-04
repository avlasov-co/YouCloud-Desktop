# Webview capability matrix (Task 0 spike)

What each system webview does with the media and cookies YouCloud Desktop needs. Produced by
`desktop/spike` (`./run.sh`). The page loads from the app origin; media comes from a loopback
server on `127.0.0.1` with Range and CORS for the app origin (plan decision D2).

| Check | Linux — WebKitGTK 2.52.6 (Ubuntu 24.04, Tauri 2.13) | Windows — WebView2 | macOS — WKWebView |
|---|---|---|---|
| `mp3` progressive | pass | not run | not run |
| `m4a` (AAC) | pass | not run | not run |
| `webm-opus` | pass (`canPlayType` "probably") | not run | not run |
| `seek` far ahead | **slow**: Range answered, but WebKit's GStreamer download buffering waits for the sequential download (8:00 in a 4.8 MB file: 4.1 s at ~1 MB/s; >20 s at 128 KB/s) | not run | not run |
| `hls-native` | **fail**: `canPlayType('application/vnd.apple.mpegurl')` is empty | not run | not run |
| `hls-js` MP3-in-TS / AAC | pass (MSE present) | not run | not run |
| `loopback-from-app-origin` | pass: 206 from `tauri://localhost`, no mixed-content block | not run | not run |
| `capture-stream` | **absent** | not run | not run |
| `media-element-source` (CORS-readable) | pass (peak 0.127) | not run | not run |
| `cookies` (HttpOnly, via `cookies_for_url`) | pass | not run | not run |
| `init-script-subframe` (cross-origin iframe) | pass, with `initialization_script_for_all_frames` | not run | not run |

User agent on Linux: `Mozilla/5.0 (X11; Ubuntu; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/60.5 Safari/605.1.15`.

Windows has still not been run.

## macOS, measured on a Mac

`desktop/spike` was run here (macOS, WKWebView) and wrote `results-darwin.json`; `./run.sh` exits 0.
The macOS column above still says "not run" and should be filled from that file. What it found:

- `mp3`, `m4a`, `webm-opus` all play (`currentTime` ~1.05-1.10).
- `seek` far ahead is fine: ~1.0 s, played to 480.6, and the far Range (`bytes=3833856-4800513`) was
  requested on its own, so there is none of the sequential-download wait Linux has. The limitation
  below is WebKitGTK-only.
- `hls-native` works, where it does not on WebKitGTK: `canPlayType` answers and native playback
  reached ~1.0.
- `hls-js` MP3-in-TS and AAC report false: `Hls.isSupported()` is false because WKWebView has no MSE.
  This is not a defect — `state.svelte.ts` already prefers native HLS and only builds an hls.js
  instance when `canPlayType` for HLS comes back empty, so macOS plays playlists natively and never
  asks hls.js. `run.sh` now gates HLS as a route (native *or* hls.js), the same way it gates the wave
  as capture *or* element source; gating on hls.js by name failed macOS for something that works.
- `loopback-from-app-origin` works: 206 from `tauri://localhost`.
- `capture-stream` is absent, as on WebKitGTK, so `WAVE_VIA_SOURCE` is right for macOS too; the
  `media-element-source` fallback measured fine (peak 0.127, context running).
- `init-script-subframe` works.
- `cookies` reports empty: Tauri's `cookies_for_url` finds nothing on macOS. The app does not use it
  there — `desktop/src-tauri/src/cookies.rs` has a `#[cfg(target_os = "macos")]` path that reads the
  WKWebView cookie store through `objc2` precisely because of this. So the spike was measuring an API
  the app deliberately avoids, and `run.sh` now reports it as a note instead of gating on it. Whether
  the macOS path itself returns the right cookies still wants a live sign-in check on a Mac; the spike
  cannot show it, since it does not exercise that path.

## Switches for Task 4

- **`WAVE_VIA_SOURCE` = on.** `captureStream` is absent on WebKitGTK. The wave falls back to `createMediaElementSource`, only for elements served by the loopback, since those are always CORS-readable and the fallback can't silence the music.
- **`FORCE_HLSJS` = no change needed.** `state.svelte.ts:232` already uses hls.js when `canPlayType` for HLS is empty, and hls.js plays both fixture playlists.
- **`PREFER_M4A` = probe-based.** Opus plays on WebKitGTK. The site prefers `audio/mp4` only when `canPlayType('audio/webm; codecs="opus"')` is empty, so it adapts to whatever macOS reports without a host check.

## Known limitation

Seeking far into a progressive file on Linux waits for the download to reach that point. Most YouCloud audio is either HLS (SoundCloud; hls.js fetches segments by URL, so this doesn't apply) or a few MB of audio at network speed. Long YouTube videos and mixes are where it shows. A later fix would play progressive media through MSE (hls.js-style fetching by Range) on WebKitGTK.
