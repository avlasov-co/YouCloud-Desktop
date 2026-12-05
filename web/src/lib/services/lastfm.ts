// Last.fm (https://www.last.fm/): what the listener plays here shows up on their Last.fm profile.
//
// Last.fm asks every app for a key and a secret of its own, which a person registers once at
// last.fm/api/account/create; there is nothing to scrape and no way to guess one, so the listener
// puts theirs in Settings, next to the tokens they paste for the other services. The secret never
// leaves this browser: it is used only to sign requests, and the signature is what Last.fm checks.
//
// A write (a scrobble, a love) is signed: every parameter but `format`, `callback` and the
// signature itself, sorted by name, each name and value run together, the secret stuck on the end,
// and the whole thing MD5'd. A read needs only the key.

import { tr } from '../i18n.svelte'
import { md5 } from '../md5'
import { request } from '../net'

const API = 'https://ws.audioscrobbler.com/2.0/'
/** The app's name as Last.fm shows it under a scrobble. */
const APP = 'YouCloud'

/** What the listener gave in Settings: their registered app's two halves. */
export interface LastFmKeys {
  key: string
  secret: string
}

let keys: LastFmKeys | null = null
/** The session key Last.fm gave for this listener, once they have allowed the app. */
let sessionKey: string | null = null

export const setKeys = (k: LastFmKeys | null) => (keys = k)
export const hasKeys = () => !!keys?.key && !!keys?.secret
export const setSessionKey = (sk: string | null) => (sessionKey = sk)
export const signedIn = () => hasKeys() && !!sessionKey
/** The session key Last.fm gave, or null before the listener has allowed the app. */
export const currentSessionKey = () => sessionKey

/** Last.fm answers 200 even when it refused; the refusal is in the body. */
export class LastFmError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message)
  }
}

/** The parameters that go into a signature: everything sent but these three. */
const UNSIGNED = new Set(['format', 'callback', 'api_sig'])

/**
 * Last.fm's signature: the parameters sorted by name, each name and value concatenated with
 * nothing between them, the secret appended, MD5'd. `api_key` and the session key are part of it.
 */
export function sign(params: Record<string, string>, secret: string): string {
  const joined = Object.keys(params)
    .filter((name) => !UNSIGNED.has(name))
    .sort()
    .map((name) => name + params[name])
    .join('')
  return md5(joined + secret)
}

async function call<T>(method: string, params: Record<string, string>, write = false): Promise<T> {
  if (!keys) throw new Error(tr('Last.fm: добавь ключ приложения в Настройках'))
  const all: Record<string, string> = { method, ...params }
  if (write && sessionKey) all.sk = sessionKey
  const query = new URLSearchParams({ ...all, api_key: keys.key, format: 'json' })
  if (!write) {
    const r = await request(`${API}?${query}`, { method: 'GET' })
    return read<T>(method, await r.text())
  }
  all.api_sig = sign({ ...all, api_key: keys.key }, keys.secret)
  const r = await request(API, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...all, api_key: keys.key, api_sig: all.api_sig }).toString() })
  return read<T>(method, await r.text())
}

function read<T>(method: string, body: string): T {
  let parsed: any
  try {
    parsed = JSON.parse(body)
  } catch {
    throw new LastFmError(-1, `Last.fm ${method}: ${body.slice(0, 120)}`)
  }
  if (typeof parsed?.error === 'number') throw new LastFmError(parsed.error, parsed.message || `Last.fm ${method}`)
  return parsed as T
}

// ---------------------------------------------------------------------------------------- sign-in

/**
 * Starts sign-in, the way Last.fm describes for a desktop app: the app asks for a token, the
 * listener opens the address it comes with and allows the app there, and the token turns into a
 * session key once they have. Nothing has to listen for a redirect, which an app without a server
 * of its own could not register for anyway.
 */
export async function beginAuth(): Promise<{ token: string; url: string }> {
  const r = await call<{ token: { name: string; value: string } }>('auth.getToken', {}, true)
  const value = r?.token?.value
  if (!value) throw new Error(tr('Last.fm не выдал токен'))
  return { token: value, url: `https://www.last.fm/api/auth/?api_key=${encodeURIComponent(keys!.key)}&token=${encodeURIComponent(value)}` }
}

/**
 * Exchanges that token for a session key, which is what every write is sent with. Until the
 * listener has allowed the app Last.fm answers 14 ("this token has not been authorized"), so this
 * is asked again and again; it gives the name their account went by.
 */
export async function handshake(token: string): Promise<string> {
  const r = await call<{ session: { key: string; name: string } }>('auth.getSession', { token })
  sessionKey = r.session.key
  return r.session.name
}

/** Whether Last.fm is still waiting for the listener to allow the app: keep polling while it is. */
export const awaitingAuthorisation = (e: unknown) => e instanceof LastFmError && (e.code === 14 || e.code === 17)

/** Who the session belongs to, or null when Last.fm no longer recognises it. */
export async function whoami(): Promise<string | null> {
  if (!sessionKey) return null
  try {
    const r = await call<{ user: { name: string } }>('user.getInfo', { user: sessionKey })
    return r.user?.name ?? null
  } catch {
    return null
  }
}

// -------------------------------------------------------------------------------------- scrobbling

export interface NowPlayingTrack {
  artist: string
  track: string
  album?: string
  /** Seconds. Last.fm wants 0 for a broadcast. */
  duration: number
  albumArtist?: string
  mbid?: string
}

/**
 * "Listening now" on the profile, shown while the track plays and replaced by the scrobble when it
 * ends. Last.fm ignores an update for a track shorter than 30 seconds, and the same applies here.
 */
export async function nowPlaying(t: NowPlayingTrack): Promise<void> {
  if (t.duration && t.duration < 30) return
  await call(
    'track.updateNowPlaying',
    {
      artist: t.artist,
      track: t.track,
      album: t.album ?? '',
      albumArtist: t.albumArtist ?? '',
      duration: String(Math.round(t.duration)),
      chosenWithUserAgent: '0',
      context: 'auto',
    },
    true,
  )
}

/**
 * The scrobble itself: Last.fm counts a play once, and wants the moment it started rather than the
 * moment it finished. It refuses a track under 30 seconds, and one played for under half its length.
 */
export async function scrobble(t: NowPlayingTrack, startedAt: Date): Promise<void> {
  if (t.duration && t.duration < 30) return
  await call(
    'track.scrobble',
    {
      artist: t.artist,
      track: t.track,
      album: t.album ?? '',
      albumArtist: t.albumArtist ?? '',
      /** Unix seconds, not milliseconds: Last.fm reads the number as seconds. */
      timestamp: String(Math.floor(startedAt.getTime() / 1000)),
      duration: String(Math.round(t.duration)),
      context: 'auto',
    },
    true,
  )
}

/** Hearts a track on Last.fm, or takes the heart away. */
export async function love(t: NowPlayingTrack, loved: boolean): Promise<void> {
  await call(loved ? 'track.love' : 'track.unlove', { artist: t.artist, track: t.track }, true)
}

/** What Last.fm thinks the listener is playing — the round trip that proves a scrobble landed. */
export async function lastPlayed(): Promise<string | null> {
  const r = await call<{ nowplaying?: { artist?: { name?: string }; name?: string } }>('user.getRecentTracks', { limit: '1' })
  const np = r.nowplaying
  if (np?.name) return `${np.artist?.name ?? ''} — ${np.name}`
  return null
}
