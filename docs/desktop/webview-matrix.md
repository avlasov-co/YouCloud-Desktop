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

Windows and macOS were not available in the workspace this was written in. CI (`.github/workflows/build-desktop.yml`) runs `desktop/spike/run.sh` on both and fails on any gating check.

## Switches for Task 4

- **`WAVE_VIA_SOURCE` = on.** `captureStream` is absent on WebKitGTK. The wave falls back to `createMediaElementSource`, only for elements served by the loopback, since those are always CORS-readable and the fallback can't silence the music.
- **`FORCE_HLSJS` = no change needed.** `state.svelte.ts:232` already uses hls.js when `canPlayType` for HLS is empty, and hls.js plays both fixture playlists.
- **`PREFER_M4A` = probe-based.** Opus plays on WebKitGTK. The site prefers `audio/mp4` only when `canPlayType('audio/webm; codecs="opus"')` is empty, so it adapts to whatever macOS reports without a host check.

## Known limitation

Seeking far into a progressive file on Linux waits for the download to reach that point. Most YouCloud audio is either HLS (SoundCloud; hls.js fetches segments by URL, so this doesn't apply) or a few MB of audio at network speed. Long YouTube videos and mixes are where it shows. A later fix would play progressive media through MSE (hls.js-style fetching by Range) on WebKitGTK.
