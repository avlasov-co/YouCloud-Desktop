// Scrobbling to Last.fm: what plays here lands on the listener's Last.fm profile, the way friends'
// "now playing" lands on YouCloud's own. The rules are Last.fm's, not ours — a track has to be over
// half a minute long, and has to have been played for half its length (or four minutes, whichever
// comes first) before it counts — so this watches the player and sends at the moment each applies.
//
// The same watch keeps the listener's own chronology (lib/playHistory): what was heard here, across
// every service at once, whether or not Last.fm is connected. Scrobbles go out from that list, so a
// listen heard while offline is sent when the connection comes back.
//
// It is deliberately quiet about failing: a listener with no Last.fm, or with a session that has
// expired, should never see an error in the middle of listening. Settings says what is wrong.

import { artistNames, type Track } from './catalog'
import { addPlay, keyOf, markScrobbled, readPlays, unscrobbled, type Played } from './playHistory'
import { currentTrack, player, remember, stored } from './state.svelte'
import * as lastfm from './services/lastfm'
import { reason, toast } from './toast.svelte'
import { tr } from './i18n.svelte'

/** Whether scrobbling goes out at all: off until Last.fm is connected, and remembered after that. */
export const scrobbling = $state({ on: stored('lfScrobble', false) })

/** The chronology, newest first — what the History page shows and what Last.fm is sent from. */
let plays = $state.raw<Played[]>(readPlays(stored('plays', [])))

/** How many listens are still waiting for Last.fm. */
export const fmPending = () => unscrobbled(plays).length

export const fmPlays = () => plays

/** What Last.fm is told about a track, from what the app knows about it. */
function describe(t: Track): lastfm.NowPlayingTrack {
  return {
    artist: artistNames(t) || '—',
    track: t.title,
    album: t.album?.title,
    duration: Math.round(player.duration || t.duration || 0),
  }
}

/** The moment the current track started, which is what Last.fm wants a scrobble stamped with. */
let startedAt: Date | null = null
/** What has been sent, so a track is announced once and scrobbled once. */
let announced: string | null = null
let scrobbled: string | null = null
/** The track already written to the chronology, so one listen is one entry, and that entry's key. */
let chronicled: string | null = null
let chronicledKey: string | null = null
/** Listens on their way to Last.fm right now, so the live scrobble and a flush never send one twice. */
const inFlight = new Set<string>()
let announceTimer: ReturnType<typeof setTimeout> | undefined
let sending = false

/** A track counts as heard once half of it, or four minutes of it, has gone by. */
function heardEnough(t: Track): boolean {
  const length = player.duration || t.duration || 0
  if (length < 30) return false
  return player.position >= Math.min(length / 2, 240)
}

function reset() {
  announced = null
  scrobbled = null
  chronicled = null
  chronicledKey = null
  startedAt = new Date(Date.now() - player.position * 1000)
}

function save() {
  remember('plays', plays)
}

/** Writes the listen down: the chronology keeps it even where Last.fm is off. */
function chronicle(t: Track) {
  if (chronicled === t.id) return
  chronicled = t.id
  const playedMs = Math.round(player.position * 1000)
  if (playedMs <= 0) return
  const at = Date.now()
  chronicledKey = keyOf({ id: t.id, at })
  plays = addPlay(plays, {
    id: t.id,
    at,
    playedMs,
    service: t.service,
    title: t.title,
    artist: artistNames(t),
    cover: t.cover ?? null,
    duration: Math.round(player.duration || t.duration || 0),
  })
  save()
}

async function announce(t: Track) {
  if (announced === t.id || !scrobbling.on) return
  announced = t.id
  try {
    await lastfm.nowPlaying(describe(t))
  } catch {
    // A session that expired mid-listening: Settings is where that gets fixed, not the player.
  }
}

async function finish(t: Track) {
  if (scrobbled === t.id || !scrobbling.on || !startedAt) return
  scrobbled = t.id
  // The chronology's entry for this listen: marked as sent once Last.fm has it, so a later flush
  // does not send it a second time. Claimed before the first await, so a flush started meanwhile
  // leaves it alone.
  const key = chronicledKey
  if (key) inFlight.add(key)
  try {
    await lastfm.scrobble(describe(t), startedAt)
    if (key) {
      plays = markScrobbled(plays, [key])
      save()
    }
  } catch {
    // as above; the entry stays unsent and goes with the next flush
  } finally {
    if (key) inFlight.delete(key)
  }
}

/** Sends every listen still waiting. A failure keeps them for the next try. */
export async function flushPlays(): Promise<void> {
  if (!scrobbling.on || !lastfm.signedIn() || sending) return
  const waiting = unscrobbled(plays).filter((p) => !inFlight.has(keyOf(p)))
  if (!waiting.length) return
  sending = true
  const done: string[] = []
  try {
    for (const p of waiting) {
      const key = keyOf(p)
      inFlight.add(key)
      // Last.fm wants when the listen began; the entry keeps when it ended and how much was heard.
      const began = new Date(p.at - p.playedMs)
      await lastfm.scrobble(
        { artist: p.artist || '—', track: p.title, duration: p.duration || 0 },
        began,
      )
      done.push(key)
    }
  } catch (e) {
    toast(tr('Last.fm не принял скробблы: %s', reason(e)))
  } finally {
    plays = markScrobbled(plays, done)
    save()
    for (const p of waiting) inFlight.delete(keyOf(p))
    sending = false
  }
}

/** The chronology from the beginning: the History page offers it as its own button. */
export function clearPlays() {
  plays = []
  save()
}

$effect.root(() => {
  $effect(() => {
    const t = currentTrack()
    // A new track: start the clock, and say "listening now" once the skip has settled.
    if (t && announced !== t.id) {
      reset()
      clearTimeout(announceTimer)
      if (scrobbling.on) announceTimer = setTimeout(() => void announce(t), 2_500)
    }
    if (!t) return
    void player.playing
    void player.position
    if (!player.playing || !heardEnough(t)) return
    chronicle(t)
    void finish(t)
  })
})

/** Called when the listener connects or disconnects Last.fm, so nothing carries over. */
export function resetScrobbles() {
  clearTimeout(announceTimer)
  reset()
  scrobbled = null
  if (scrobbling.on) void flushPlays()
}
