// Spotify's sound made inside the desktop app (desktop/src-tauri/src/spotify_audio.rs): the app
// decrypts the track and serves it from its own loopback, so nothing else has to be installed and
// no second window opens.
//
// Spotify gives a free account no stream an app may play outside its own player — the web player
// uses Widevine, and the protocol this one speaks refuses free accounts. Where that is the case the
// track falls back to the sound matched through YouTube Music, SoundCloud and Yandex, and this
// module remembers that so a whole queue does not fail one track at a time.

import { extensionCall } from './extension'

const KEY = 'yc.sp.native'
const FAILED_KEY = 'yc.sp.native.failed'

/** Tracks this app could not play natively, so the queue does not ask twice per replay. */
const failed = new Set<string>(
  (typeof localStorage !== 'undefined' ? localStorage.getItem(FAILED_KEY) ?? '' : '').split(',').filter(Boolean),
)

/** The listener's own switch: off leaves the matched-audio route as the only one. */
export function enabled(): boolean {
  return typeof localStorage === 'undefined' || localStorage.getItem(KEY) !== '0'
}

export function setEnabled(on: boolean) {
  if (typeof localStorage === 'undefined') return
  if (on) localStorage.removeItem(KEY)
  else {
    localStorage.setItem(KEY, '0')
    clearFailures()
  }
}

/** Whether this track was already found unplayable here. */
export const tried = (id: string) => failed.has(id)

export function markFailed(id: string) {
  if (failed.has(id)) return
  failed.add(id)
  remember()
}

/** A track played natively after all: it is worth asking again next time. */
export function forget(id: string) {
  if (!failed.delete(id)) return
  remember()
}

export function clearFailures() {
  failed.clear()
  remember()
}

function remember() {
  if (typeof localStorage === 'undefined') return
  // Only the recent ones: a queue is never longer than this, and the key must stay small.
  localStorage.setItem(FAILED_KEY, [...failed].slice(-200).join(','))
}

export type NativeStatus = { enabled: boolean; tier: 'premium' | 'free' | 'unknown'; signedIn: boolean }

/** What the app says about the account, for Settings. */
export function status(): Promise<NativeStatus | null> {
  return extensionCall<NativeStatus>('sp-native', 12_000).catch(() => null)
}
