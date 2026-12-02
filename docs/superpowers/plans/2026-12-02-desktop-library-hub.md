# YouCloud Desktop Library Hub

## Product direction

YouCloud owns the desktop interface, catalog views, discovery, queue and playback controls. Provider integrations supply each listener’s library, playlists and recommendations and resolve playback using the selected item’s original provider ID. Reuse YouCloud’s cards, shelves, navigation, theme and player. Windows and Linux remain the primary targets.

Keep the existing webview and load provider data on demand. A saved collection preview should load metadata. Opening a collection should load its tracks. Record idle and playback CPU and resident memory on Windows and Linux before claiming resource savings for the full app.

## Library and discovery

- [x] Add a desktop Library entry that opens YouCloud Favorites, Spotify, Apple Music and the other configured sources using the existing navigation and cards.
- [x] Load Spotify and Apple Music collection metadata when their tab is opened. Request further collection pages only on demand. Continue to load songs through the existing collection pages.
- [x] Show each selected provider’s recommendations and mixes under Discover. Keep pending results scoped to the current source, account and view.
- [x] Verify request counts, first and later pages, source switching, and signed-out behavior with provider fixtures and a desktop smoke test.

## Playback and subsequent coverage

Use the official Spotify engine for exact Spotify playback where supported. Verify Free and Premium behavior and active lossless quality on the primary platforms. Apple Music lossless needs a provider-supported renderer and test evidence on each platform. Playlist editing, large song libraries and station playback still need coverage.

The on-demand requests above apply to Library. The signed-in provider Home pages still prefetch saved songs, and active Spotify playback still polls its engine. Measure Windows and Linux first, then use those numbers to prioritize removing unnecessary Home requests and background playback control traffic.
