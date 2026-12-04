# Apple Music lossless on Windows and Linux — what is reachable, and what this app does instead

**Question:** can YouCloud Desktop play Apple Music in lossless on Windows and Linux?

**Short answer:** not Apple's own lossless, and not because of a missing feature. Apple's lossless is
behind FairPlay, and FairPlay keys are only ever released by an Apple engine to a client Apple
controls. What *is* reachable, and what this plan delivers, is lossless on the two paths where the
listener actually owns the audio: their own files (done, M3), and a bit-perfect output path so the
operating system does not quietly resample what we hand it. Apple Music on Windows gets a handoff to
Apple's own app, which is the only thing on that OS that can legally play Apple's lossless.

## 1. "Lossless" is three separate gates

Most arguments about this conflate three independent things. Each can be the reason a track is not
lossless, and only two of them are ours to fix.

| Gate | What it means | Ours to fix? |
| --- | --- | --- |
| **G1 codec** | The bytes are actually lossless (ALAC/FLAC/PCM), and the player can decode them without a lossy step. | **Yes.** This is M3: the app probes the real codec and decodes with Symphonia when the webview cannot. |
| **G2 keys** | The bytes are encrypted (FairPlay/Widevine) and the keys come from a DRM engine. | **No.** Not for Apple's catalogue, on any OS. |
| **G3 output path** | Decoded samples reach the DAC unchanged: no resample, no float round-trip, no Bluetooth codec. | **Partly.** The OS mixer is the usual culprit and can be bypassed. |

An app can pass G1 and G3 and still be nowhere, if G2 fails. And passing G1 is worthless if G3 then
resamples 96 kHz to the mixer's 48 kHz — which is the common, invisible failure on both Windows and
Linux.

## 2. Gate 2, the one that decides it

Apple Music's lossless is ALAC, encrypted with FairPlay. The keys are released by Apple's own
licensing engine, and the chain ends in a client Apple ships and signs. Structurally:

- **macOS / iOS**: the system FairPlay stack, with keys released to Apple's media apps and, for the
  protected parts, hardware-backed security. This is why lossless is an Apple-app feature there.
- **Windows**: Apple ships its own client (the Apple Music app from the Microsoft Store, and iTunes
  for downloaded songs) and it does play lossless there — FairPlay in software, inside Apple's app.
  Nothing else on that OS is given the keys. There is no third-party content-decryption module on
  Windows that serves Apple's keys, and no API by which one could be added.
- **Linux**: no Apple client, no FairPlay engine, and no route to either.

The web player is not a way round this either: `music.apple.com` streams AAC 256 in the browser, not
ALAC. So a webview — which is what this app's site is — has no lossless Apple path even on macOS.

**Verdict on G2:** playing Apple Music's own lossless from a third-party app on Windows or Linux
would mean breaking a DRM system, not using an interface. That is out of scope for this app and this
plan, and no amount of engineering here changes it. Where the app cannot serve Apple audio it says so
(`web/src/lib/services/applemusic.ts`, and the message in Settings) rather than failing silently.

What Apple Music *is* good for in this app, and keeps being: the library, the metadata, the ISRC that
makes matching accurate, and the listener's own playlists. Only the sound comes from elsewhere.

## 3. Gate 3, where there is real work to do

This gate is worth more than it looks, because it silently affects everything the app plays,
including the lossless files we decode ourselves.

- **Windows**: in shared mode WASAPI resamples every stream to the device's mix format (commonly
  48 kHz float) and mixes it with everything else. A 24-bit/96 kHz file decoded perfectly is
  resampled on the way out. Exclusive mode bypasses the mixer and takes the device's native format.
- **Linux**: PulseAudio and PipeWire do the same. `hw:`/`plughw:` ALSA direct, or a PipeWire
  quantum that matches the stream, is the way round it.
- **Bluetooth**: whatever the OS, a lossy codec (SBC, AAC) makes "lossless" a label only. The app
  cannot fix that, but it can say so instead of showing a badge.

So the honest feature is not "Apple Music lossless" but **"bit-perfect output for what this app
plays"**, with the app telling the listener when the path is not actually bit-perfect.

## 4. The routes, and their verdicts

| Route | Verdict | Why |
| --- | --- | --- |
| Decrypt Apple Music's ALAC in-app | **No** | FairPlay (G2). Not a missing feature. |
| Apple's web player in the webview | **No** | AAC 256 in browsers; no lossless, and DRM either way. |
| Widevine/CDM in the app | **No** | Apple's keys are not in any CDM available to us on Windows or Linux. |
| **Listener's own FLAC/ALAC/PCM, decoded by the app** | **Yes — done (M3)** | They own the bytes. Probed, decoded at native depth, byte-exact test. |
| **Bit-perfect output (exclusive WASAPI / ALSA direct)** | **Yes — this plan** | Fixes G3 for everything the app plays, on both OSes. |
| **Handoff to Apple's own app on Windows** | **Yes — planned, not built** | The only legal Apple lossless on that OS. YouCloud stays the hub; Apple plays it. Needs a bridge command that opens an external URL, which this app does not have yet and which should not be added without a live desktop to test it on. |
| Handoff on macOS | Same mechanism, also not built | Apple Music.app is already there. |
| Handoff on Linux | **No** | There is nothing to hand off to. |

## 5. What this means for the app

1. **Say which gate failed.** A track that cannot be served says so, and the lossless badge means
   "this file is lossless and this path carried it unchanged", not "the extension is .flac".
2. **Own the output path.** Offer exclusive-mode output where the OS allows it, and report the device
   and rate actually in use so the listener can see a resample rather than guess at one.
3. **Hand Apple's catalogue to Apple's app** where one exists (Windows, macOS), as an explicit action
   on a track the listener chooses — not a silent redirect. Not built: the app has no command to open
   an external URL, and adding one from a workspace that cannot run the desktop app would put an
   untested "open anything" door in front of web content.
4. **Keep lossless where it is real**: the listener's own library, and Spotify's own FLAC when the
   account has it (M2's format order already prefers `FLAC_FLAC_24BIT` over every lossy file).

## 6. Verification

Structural claims (G2) come from how FairPlay releases keys and from what the app's own spike
measured about DRM on the other services (`desktop/spike/spotify-wire-darwin.json` records the
equivalent for Spotify: the web player asks for Widevine, and no non-DRM route exists). The
version-dependent claims — which Windows build of Apple's app plays lossless, at what maximum rate,
and whether a given device allows exclusive mode — need a live check on real machines, which this
workspace does not have. They are marked as such rather than asserted.
