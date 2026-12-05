// Scrobbling to Last.fm: what plays here lands on the listener's Last.fm profile, the way friends'
// "now playing" lands on YouCloud's own. The rules are Last.fm's, not ours — a track has to be over
// half a minute long, and has to have been played for half its length (or four minutes, whichever
// comes first) before it counts — so this watches the player and sends at the moment each applies.
//
// It is deliberately quiet about failing: a listener with no Last.fm, or with a session that has
// expired, should never see an error in the middle of listening. Settings says what is wrong.

import { artistNames, type Track } from './catalog'
import { currentTrack, player, stored } from './state.svelte'
import * as lastfm from './services/lastfm'

/** Whether scrobbles go out at all: off until Last.fm is connected, and remembered after that. */
export const scrobbling = $state({ on: stored('lfScrobble', false) })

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
let announceTimer: ReturnType<typeof setTimeout> | undefined

/** A track counts as heard once half of it, or four minutes of it, has gone by. */
function heardEnough(t: Track): boolean {
  const length = player.duration || t.duration || 0
  if (length < 30) return false
  return player.position >= Math.min(length / 2, 240)
}

function reset() {
  announced = null
  scrobbled = null
  startedAt = new Date(Date.now() - player.position * 1000)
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
  try {
    await lastfm.scrobble(describe(t), startedAt)
  } catch {
    // as above
  }
}

$effect.root(() => {
  $effect(() => {
    const t = currentTrack()
    if (!t || !scrobbling.on) return
    // A new track: start the clock, and say "listening now" once the skip has settled.
    if (announced !== t.id) {
      reset()
      clearTimeout(announceTimer)
      announceTimer = setTimeout(() => void announce(t), 2_500)
    }
    void player.playing
    void player.position
    if (player.playing && heardEnough(t)) void finish(t)
  })
})

/** Called when the listener connects or disconnects Last.fm, so nothing carries over. */
export function resetScrobbles() {
  clearTimeout(announceTimer)
  reset()
  scrobbled = null
}
