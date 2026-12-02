# Desktop Provider Playback Implementation Plan

**Goal**

Play the exact recording from the selected streaming provider under the listener’s account on Windows and Linux first. macOS support is secondary. Apple Music lossless and Spotify Premium lossless each need playback evidence on the target systems.

**Architecture**

Keep the Tauri shell and Svelte player. Spotify uses the listener’s separately installed Spotify Soloist process. YouCloud’s Rust host communicates through Soloist’s documented loopback API. Apple Music requires a separate playback engine and a signed native MusicKit trial on macOS. Apple’s Windows app can play lossless, but its documented third-party playback options have yet to demonstrate in-app lossless on Windows or Linux.

This plan supersedes the cross-provider fallback and platform order in [the earlier plan](2026-11-30-service-streaming.md). It implements the desktop requirements agreed on December 2, 2026.

## Task 1. Exact-source desktop playback routing

- [x] Add a regression test for Spotify track URIs and the explicit Apple Music provider error. The browser test pins the existing web-only Spotify behavior.
- [x] Implement the routing in `web/src/lib/live.ts` and use it in `web/src/lib/state.svelte.ts`. Resolve the provider on selection and exclude provider sessions from HTML audio prebuffering.
- [x] Run the regression and Svelte type checks.

## Task 2. Spotify Soloist integration

- [x] Use fixture tests to pin the loopback protocol, exact recording URI, advertised controls and ad state. A command acknowledgement alone leaves playback unconfirmed.
- [x] Add the local Rust client and desktop bridge calls. Restrict its network destination to the user-provided port on IPv4 loopback. Keep Spotify API keys and pairing in Soloist.
- [x] Add a desktop Settings connection field and drive YouCloud’s Spotify controls from Soloist’s reported state. Tests cover a delayed acknowledgement-to-play transition, restoration across app reload, and local audio handoff.
- [ ] Verify Free restrictions and ads, Premium ad-free music, and the active stream quality on real accounts. Confirm the terms for distribution in a multi-service product before releasing the integration. Link users to Spotify’s own Soloist download.

## Task 3. Apple Music feasibility

- [ ] Check official in-app playback and active quality on the primary platforms. Keep a direct provider error where the available engines cannot meet the lossless requirement.
- [ ] Use a signed MusicKit test target on macOS to validate the subscription, exact item identity, and `ApplicationMusicPlayer.state.audioVariant` during playback. Treat `nil` and lossy quality as separate outcomes.
- [ ] Add a native renderer to the desktop player only for platforms whose provider path passes the quality check. Report unsupported and signed-out states explicitly.

## Task 4. Installed build verification

- [ ] Run web regressions and Rust protocol tests against fixtures. Run desktop packages on Linux and Windows against a real Spotify account and repeat across an expired or disconnected Soloist session, a local file transition, and an unavailable provider track. Verify the Windows helper still launches without its own console.
- [ ] Record separate results for test fixtures, exact-source playback, Free and Premium behavior, and confirmed lossless. macOS follows the Windows and Linux checks.
