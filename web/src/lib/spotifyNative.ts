// Spotify's sound made inside the desktop app (desktop/src-tauri/src/spotify_audio.rs): the app
// decrypts the track and serves it from its own loopback, so nothing else has to be installed and
// no second window opens.
//
// Spotify gives a free account no stream an app may play outside its own player — the web player
// uses Widevine, and the protocol this one speaks refuses free accounts. Where that is the case the
// track falls back to the sound matched through YouTube Music, SoundCloud and Yandex, and this
// module remembers that so a whole queue does not fail one track at a time: once from the account
// record (a free tier is known before anything is asked for a track), and once per track from what
// the app actually answered.

import { extensionCall } from './extension'

const KEY = 'yc.sp.native'
const FAILED_KEY = 'yc.sp.native.failed'
const TIER_KEY = 'yc.sp.tier'

/** Tracks this app could not play natively, so the queue does not ask twice per replay. */
const failed = new Set<string>(
  (typeof localStorage !== 'undefined' ? localStorage.getItem(FAILED_KEY) ?? '' : '').split(',').filter(Boolean),
)

/** Whether the tier has been asked for since the last failure: one ask is enough. */
let asked = false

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

/**
 * The app could not play this track's own audio, so the queue stops asking for it that way.
 *
 * The first failure is also where the account's tier becomes known: asking once costs nothing at
 * this point (the track has already fallen back), and it is what keeps every later track of a free
 * account from waiting on a route that cannot answer. Without it the tier is only learned when the
 * listener opens Settings.
 */
export function noteFailure(id: string) {
  markFailed(id)
  if (tier() === 'unknown' && !asked) {
    asked = true
    void status().catch(() => {
      asked = false
    })
  }
}

export type NativeStatus = { enabled: boolean; tier: 'premium' | 'free' | 'unknown'; signedIn: boolean }

/**
 * What the app says about the account, for Settings. Asking is also how the tier becomes known
 * here: it is remembered, so a free account never waits on the built-in client for a single track.
 */
export async function status(): Promise<NativeStatus | null> {
  const got = await extensionCall<NativeStatus>('sp-native', 12_000).catch(() => null)
  if (got && (got.tier === 'premium' || got.tier === 'free')) setTier(got.tier)
  return got
}
/**
 * What Spotify said the last time the app asked. A free account is remembered across launches so
 * the first track of a session does not wait for a route that cannot answer; `unknown` is kept
 * too, because "Spotify did not say" is a different answer from "Spotify said premium".
 */
export function tier(): 'premium' | 'free' | 'unknown' {
  const stored = typeof localStorage !== 'undefined' ? localStorage.getItem(TIER_KEY) : null
  return stored === 'premium' || stored === 'free' ? stored : 'unknown'
}

export function setTier(tier: 'premium' | 'free' | 'unknown') {
  if (typeof localStorage === 'undefined') return
  localStorage.setItem(TIER_KEY, tier)
}

/** Whether a track is worth asking the built-in client for at all. */
export function worthTrying(id: string): boolean {
  return enabled() && tier() !== 'free' && !tried(id)
}


