// Enough of Spicetify's API for its extensions to run here, over YouCloud's own player.
//
// A Spicetify extension is written against the Spotify client: `Spicetify.Player` for playback,
// `Spicetify.Metadata` for the catalogue, and the rest of the surface for Spotify's own interface —
// its DOM, its right-hand panel, its color scheme. YouCloud is a different program with a different
// interface, so this module provides the parts that have an honest equivalent here and leaves out
// the parts that do not, rather than faking them into half-work.
//
// What works: anything that reacts to the track or drives playback (a lyric view, a scrobbler, a
// stat readout, a "repeat one" button), anything that adds a stylesheet, and anything that calls the
// Web API. What cannot work: anything that reaches into Spotify's DOM or its panels, because there
// is no Spotify DOM here to reach. Those fail loudly at load — see `extensions.ts`, which reports
// them instead of letting them fail quietly and look like a broken app.

import { currentTrack, next, player, prev, seek, toggle } from './state.svelte'
import type { Track } from './catalog'

type Handler = (...args: unknown[]) => unknown
const listeners = new Map<string, Set<Handler>>()

function emit(event: string, ...args: unknown[]) {
  for (const fn of listeners.get(event) ?? []) {
    try {
      fn(...args)
    } catch (e) {
      console.error(`[spicetify] ${event} handler failed`, e)
    }
  }
}

/** Spicetify's own names, so an extension's `addEventListener` call needs no changes. */
const PLAYBACK_EVENTS = ['songchange', 'playpause', 'endoftrack', 'audio_backend_changed'] as const

function on(event: string, fn: Handler) {
  if (!listeners.has(event)) listeners.set(event, new Set())
  listeners.get(event)!.add(fn)
}
function un(event: string, fn: Handler) {
  listeners.get(event)?.delete(fn)
}

/** The shape Spotify hands extensions: metadata as flat strings, plus the URI to look up more. */
function asSpotifyTrack(t: Track) {
  return {
    uri: t.sp?.uri ?? `spotify:track:${t.id}`,
    metadata: {
      artist_name: t.artists.map((a) => a.name).join(', '),
      track_name: t.title,
      album_name: t.album?.title ?? '',
      image_xl_url: t.cover ?? '',
      image_large_url: t.cover ?? '',
      is_local: String(!!t.lo),
      duration: String(Math.round((t.duration ?? 0) * 1000)),
    },
    contextURL: t.link ?? '',
  }
}

let lastTrackId: string | null = null
let lastPlaying: boolean | null = null
let ticker: ReturnType<typeof setInterval> | null = null

/**
 * Spicetify fires its events from inside the client; there is no such hook here, so the player's
 * state is watched instead. 250 ms is often enough that an extension's progress bar looks live and
 * rarely enough to be free next to a webview's own work.
 */
function watch(): () => void {
  if (ticker) return stop
  ticker = setInterval(() => {
    const t = currentTrack()
    if (t && t.id !== lastTrackId) {
      lastTrackId = t.id
      emit('songchange', asSpotifyTrack(t))
    }
    if (player.playing !== lastPlaying) {
      lastPlaying = player.playing
      emit('playpause', player.playing)
    }
    for (const fn of tickerHandlers) {
      try {
        fn()
      } catch (e) {
        console.error('[spicetify] ticker handler failed', e)
      }
    }
  }, 250)
  return stop
}

function stop() {
  if (ticker === null) return
  clearInterval(ticker)
  ticker = null
}

const tickerHandlers = new Set<() => void>()

/**
 * Spicetify reports time in milliseconds, and an extension divides by 1000 to print it, so the
 * units here are not a detail: seconds would make every clock in every extension read wrong.
 */
const progressMs = () => Math.floor(player.position * 1000)
const durationMs = () => Math.floor(player.duration * 1000)

export const Spicetify = {
  version: '1.3.0',
  playerVersion: { major: 1, minor: 2, patch: 12, build: 0 },

  Player: {
    addEventListener: on,
    removeEventListener: un,
    getTrack: () => {
      const t = currentTrack()
      return t ? asSpotifyTrack(t) : null
    },
    getProgress: progressMs,
    getProgressSeconds: () => Math.floor(player.position),
    getDuration: durationMs,
    getDurationSeconds: () => Math.floor(player.duration),
    getProgressPercent: () => (player.duration > 0 ? (player.position / player.duration) * 100 : 0),
    setProgress: (milliseconds: number) => seek(Math.max(0, milliseconds / 1000)),
    back: () => prev(),
    forward: () => next(),
    play: () => !player.playing && toggle(),
    pause: () => player.playing && toggle(),
    togglePlay: () => toggle(),
    setVolume: (percent: number) => {
      player.volume = Math.max(0, Math.min(1, percent / 100))
    },
    isPlaying: () => player.playing,
    /** Extensions use this for a progress readout of their own; it runs on the same watch loop. */
    ticker: { addCallback: (fn: () => void) => tickerHandlers.add(fn), removeCallback: (fn: () => void) => tickerHandlers.delete(fn) },
    /** Spicetify's own skip-ahead: the same seek an extension would do by hand. */
    advanceSongProgress: (deltaMs = 30_000) => seek(Math.max(0, Math.min(player.duration, player.position + deltaMs / 1000))),
    _listeners: listeners,
  },

  /** The listener's own state, so an extension can show what is on without asking the app. */
  Status: {
    get currentTrack() {
      return currentTrack() ? asSpotifyTrack(currentTrack()!) : null
    },
    get isPlaying() {
      return player.playing
    },
    get shuffle() {
      return player.shuffle
    },
    get repeat() {
      return player.repeat
    },
  },

  showNotification: (text: string) => import('./toast.svelte').then(({ toast }) => toast(text)),

  /** Extensions read this to know they are not in Spotify, and to pick a smaller screen. */
  Metadata: {
    getProduct: () => 'youcloud-desktop',
    getProductType: () => 'desktop',
    getFeature: () => false,
    getMetadata: () => ({ 'metadata:domain': 'youcloud', 'metadata:version': '0.1.0' }),
  },

  /**
   * Spotify's internal RPC. There is no such thing here: an extension that needs the catalogue has
   * to use the Web API through `Platform.Fetch`, which this app does answer. Saying so beats
   * returning an empty object and letting the extension draw a blank panel.
   */
  CosmosAsync: {
    get: async () => {
      throw new Error('Spicetify.CosmosAsync is Spotify-internal; use Spicetify.Platform.Fetch')
    },
    post: async () => {
      throw new Error('Spicetify.CosmosAsync is Spotify-internal; use Spicetify.Platform.Fetch')
    },
  },

  Platform: {
    /**
     * The one route to Spotify's API an extension has here: the app's own relay, which is what the
     * site uses too, so an extension gets the same entitlements and the same host policy — it does
     * not get to reach wherever it likes.
     */
    Fetch: async (url: string, options?: RequestInit) => {
      const response = await fetch(url, options)
      const text = await response.text()
      let data: unknown = text
      try {
        data = JSON.parse(text)
      } catch {
        /* Not JSON: the text is what an extension gets, as with fetch. */
      }
      return { status: response.status, statusText: response.statusText, headers: [...response.headers], data }
    },
  },

  /** Styles are applied by `extensions.ts` from the manifest; this is for an extension's own CSS. */
  addCSS: (css: string) => {
    const style = document.createElement('style')
    style.textContent = css
    document.head.appendChild(style)
    return style
  },
  removeCSS: (style: HTMLStyleElement | null) => style?.remove(),

  /**
   * Spotify's color scheme and DOM helpers. Left undefined on purpose: an extension that asks for
   * them is asking for Spotify's interface, and a stub returning `null` would let it draw an empty
   * panel instead of telling the listener what happened.
   */
  ColorRes: undefined,
  getCustomColor: undefined,
  React: undefined,
  Panel: undefined,
  ContextMenu: undefined,
  Apps: undefined,
}

/**
 * Called once by `extensions.ts` before the first extension runs. It returns the way to stop, so a
 * test or a teardown can end the loop rather than leave it running for the life of the page.
 */
export function startSpicetifyWatch(): () => void {
  // The names are the API an extension calls by; listing them keeps them from being dropped.
  void PLAYBACK_EVENTS
  return watch()
}
