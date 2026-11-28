// The order to try YouTube's audio formats in: highest bitrate first, but formats this browser
// can't play last — Opus in WebM where a webview has no decoder for it, so AAC comes first there.

export type AudioFormat = { url: string; mimeType: string; bitrate: number }

export function orderAudio<T extends AudioFormat>(formats: T[], canPlay: (type: string) => string): T[] {
  const playable = (f: T) => (canPlay(f.mimeType) === '' ? 1 : 0)
  return [...formats].sort((a, b) => playable(a) - playable(b) || b.bitrate - a.bitrate)
}
