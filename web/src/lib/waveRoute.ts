// How the full player's wave hears the playing <audio> (lib/hearing.ts). captureStream where the
// browser has it: a refusal there silences only the wave. WebKit (the desktop app on macOS and
// Linux) has none, so there the sound goes through Web Audio instead, which carries the music
// itself: only for media from the app's loopback, which always answers in CORS, or hls.js's
// MediaSource (a same-origin blob:), so it can't fail to be read and take the music down with it.

export type WaveRoute = 'capture' | 'source' | 'none'

export function waveRoute(hasCaptureStream: boolean, src: string, proxyBase: string): WaveRoute {
  if (hasCaptureStream) return 'capture'
  if (proxyBase && (src.startsWith(proxyBase + '/') || src.startsWith('blob:'))) return 'source'
  return 'none'
}
