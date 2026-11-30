// How a track known only by its metadata (Spotify's, Apple Music's) finds its sound: by title,
// artists and duration through YouTube Music first, SoundCloud and Yandex Music as fallbacks.
// Moved out of services/spotify.ts unchanged; scripts/audio-match-golden-test.mjs holds Spotify's
// behaviour to what it was. Matches found on YouTube are remembered across sessions.

import { tr } from '../i18n.svelte'
import { accounts } from '../accounts.svelte'
import { tracks as catalogTracks, type Track } from '../catalog'
import type { Stream } from '../live'
import * as soundcloud from './soundcloud'
import {
  cleanAudioTitle,
  matchCandidateScore,
  popularYouTubeFallbackScore,
  resolveSpotifyPriorityBonuses,
  TIER_LOOSE,
  TIER_STRICT,
  type SpotifyAudioPriority,
} from './spotifyMatch'
import * as yandex from './yandex'
import * as youtube from './youtube'

export type MatchOptions = {
  /** Thrown when no service to find the sound on is connected. */
  noSourcesError: string
  /** Thrown when none of them has it. */
  notFoundError: string
  /** Thrown when every source found failed to play. */
  failedError: string
  /** Which service goes first: the listener's Spotify audio setting. */
  priority: SpotifyAudioPriority
  /** The recording's ISRC, when the service knows it (Apple Music): between equals, the same ISRC goes first. */
  isrc?: string
}

type Candidate =
  | { key: string; kind: 'yt'; videoId: string; score: number; label: string }
  | { key: string; kind: 'sc'; track: soundcloud.ScTrack; score: number; label: string }
  | { key: string; kind: 'ya'; track: Track; score: number; label: string }

interface MatchState {
  candidates: Candidate[]
  index: number
  failed: Set<string>
  partial?: boolean
}

interface StoredYtMatch {
  videoId: string
  score: number
  label: string
}

const MATCH_CACHE_KEY = 'yc.sp.audioMatch.v1'
const resolved = new Map<string, MatchState>()
const resolving = new Map<string, Promise<MatchState>>()
let storedMatches: Record<string, StoredYtMatch> | null = null

function loadStoredMatches(): Record<string, StoredYtMatch> {
  if (storedMatches) return storedMatches
  try {
    const raw = localStorage.getItem(MATCH_CACHE_KEY)
    storedMatches = raw ? (JSON.parse(raw) as Record<string, StoredYtMatch>) : {}
  } catch {
    storedMatches = {}
  }
  return storedMatches
}

function rememberStoredYtMatch(trackId: string, cand: Extract<Candidate, { kind: 'yt' }>) {
  const map = loadStoredMatches()
  delete map[trackId]
  map[trackId] = { videoId: cand.videoId, score: cand.score, label: cand.label }
  const keys = Object.keys(map)
  while (keys.length > 400) {
    const oldest = keys.shift()
    if (oldest) delete map[oldest]
  }
  try {
    localStorage.setItem(MATCH_CACHE_KEY, JSON.stringify(map))
  } catch {
    // ignore storage quota errors
  }
}

export function clearMatchCache() {
  resolved.clear()
  resolving.clear()
  storedMatches = {}
  try {
    localStorage.removeItem(MATCH_CACHE_KEY)
  } catch {
    // ignore
  }
}

export function playingVariant(trackId: string): string | null {
  const state = resolved.get(trackId)
  if (state) return state.candidates[state.index]?.label ?? state.candidates[0]?.label ?? null
  return loadStoredMatches()[trackId]?.label ?? null
}


function formatVariantLabel(source: string, title: string, artist: string, durSec?: number, mode?: 'strict' | 'loose' | 'popular'): string {
  const s = Math.max(0, Math.round(durSec ?? 0))
  const dur = s > 0 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : ''
  const modeNote =
    mode === 'popular'
      ? tr('самый популярный на YouTube')
      : mode === 'loose'
        ? tr('свободная длительность')
        : ''
  const suffix = [dur, modeNote].filter(Boolean).join(' · ')
  const artPart = artist.trim() ? ` — ${artist.trim()}` : ''
  return `${source}: ${title}${artPart}${suffix ? ` (${suffix})` : ''}`
}

async function buildMatchState(track: Track, opts: MatchOptions, full = false): Promise<MatchState> {
  const ytConnected = accounts.yt || (await youtube.signedIn().catch(() => false))
  const scConnected = !!accounts.sc
  const yaConnected = !!accounts.ya
  if (!ytConnected && !scConnected && !yaConnected) {
    throw new Error(opts.noSourcesError)
  }

  const bonuses = resolveSpotifyPriorityBonuses(opts.priority, scConnected)

  const artist = track.artists[0]?.name && track.artists[0].name !== 'Spotify' ? track.artists[0].name : ''
  const cleanTitle = cleanAudioTitle(track.title)
  const query = artist ? `${artist} ${cleanTitle}` : cleanTitle
  const targetArtists = track.artists.map((a) => a.name).filter((n) => n && n !== 'Spotify')

  const strict: Candidate[] = []
  const loose: Candidate[] = []
  const popular: Candidate[] = []

  const ytSongsPromise = ytConnected ? youtube.searchSongs(query).catch(() => [] as youtube.YtSong[]) : Promise.resolve([] as youtube.YtSong[])
  const ytVideosPromise = ytConnected ? youtube.searchVideos(query).catch(() => [] as youtube.YtSong[]) : Promise.resolve([] as youtube.YtSong[])
  const scPromise = scConnected ? soundcloud.searchTracks(query, 15).catch(() => [] as soundcloud.ScTrack[]) : Promise.resolve([] as soundcloud.ScTrack[])
  const yaPromise = yaConnected ? yandex.search(query).catch(() => null) : Promise.resolve(null)

  const collectYtSongs = (ytSongs: youtube.YtSong[]): { matched: number; songIds: Set<string> } => {
    let matched = 0
    const songIds = new Set<string>()
    for (const s of ytSongs) {
      songIds.add(s.videoId)
      const score = matchCandidateScore(track.title, targetArtists, track.duration, s.title, s.artists, s.duration, s.views, false)
      if (score !== null) {
        matched++
        strict.push({
          key: `yt:${s.videoId}`,
          kind: 'yt',
          videoId: s.videoId,
          score: TIER_STRICT + score + bonuses.ytSong,
          label: formatVariantLabel('YouTube Music', s.title, s.artists, s.duration, 'strict'),
        })
      } else {
        const l = matchCandidateScore(track.title, targetArtists, track.duration, s.title, s.artists, s.duration, s.views, true)
        if (l !== null) {
          loose.push({
            key: `yt:${s.videoId}`,
            kind: 'yt',
            videoId: s.videoId,
            score: TIER_LOOSE + l + bonuses.ytSong,
            label: formatVariantLabel('YouTube Music', s.title, s.artists, s.duration, 'loose'),
          })
        } else {
          const p = popularYouTubeFallbackScore(track.title, targetArtists, track.duration, s.title, s.artists, s.duration, s.views)
          if (p !== null) {
            popular.push({
              key: `yt:${s.videoId}`,
              kind: 'yt',
              videoId: s.videoId,
              score: p + 1_000,
              label: formatVariantLabel('YouTube Music', s.title, s.artists, s.duration, 'popular'),
            })
          }
        }
      }
    }
    return { matched, songIds }
  }

  const collectSoundCloud = (scTracks: soundcloud.ScTrack[]) => {
    for (const s of scTracks) {
      const streams = s.media?.transcodings ?? []
      if (s.streamable === false || s.policy === 'BLOCK' || s.policy === 'SNIP') continue
      if (streams.length && !streams.some((x) => !x.format.protocol.includes('encrypted') && !x.snipped)) continue
      const candArtist = s.publisher_metadata?.artist?.trim() || s.user?.username || ''
      const candDur = Math.round((s.full_duration ?? s.duration ?? 0) / 1000)
      const score = matchCandidateScore(track.title, targetArtists, track.duration, s.title ?? '', candArtist, candDur, undefined, false, true)
      // The same recording (ISRC) wins a tie, and only a tie.
      const sameIsrc = !!opts.isrc && s.publisher_metadata?.isrc?.toUpperCase() === opts.isrc.toUpperCase() ? 1 : 0
      if (score !== null) {
        strict.push({
          key: `sc:${s.id}`,
          kind: 'sc',
          track: s,
          score: TIER_STRICT + score + bonuses.sc + sameIsrc,
          label: formatVariantLabel('SoundCloud', s.title ?? '', candArtist, candDur, 'strict'),
        })
      } else {
        const l = matchCandidateScore(track.title, targetArtists, track.duration, s.title ?? '', candArtist, candDur, undefined, true, true)
        if (l !== null) {
          loose.push({
            key: `sc:${s.id}`,
            kind: 'sc',
            track: s,
            score: TIER_LOOSE + l + bonuses.sc + sameIsrc,
            label: formatVariantLabel('SoundCloud', s.title ?? '', candArtist, candDur, 'loose'),
          })
        }
      }
    }
  }

  let scCollected = false
  let ytSongsCollected = false
  let ytSongsMatched = 0
  let songIds = new Set<string>()

  if (!full) {
    if (bonuses.preferSoundCloud) {
      collectSoundCloud(await scPromise)
      scCollected = true
      if (strict.length > 0) {
        strict.sort((a, b) => b.score - a.score)
        loose.sort((a, b) => b.score - a.score)
        return { candidates: [...strict, ...loose], index: 0, failed: new Set(), partial: true }
      }
    } else if (ytConnected) {
      const res = collectYtSongs(await ytSongsPromise)
      ytSongsMatched = res.matched
      songIds = res.songIds
      ytSongsCollected = true
      if (strict.length > 0) {
        strict.sort((a, b) => b.score - a.score)
        loose.sort((a, b) => b.score - a.score)
        popular.sort((a, b) => b.score - a.score)
        return { candidates: [...strict, ...loose, ...popular], index: 0, failed: new Set(), partial: true }
      }
    }
  }

  if (ytConnected && !ytSongsCollected) {
    const res = collectYtSongs(await ytSongsPromise)
    ytSongsMatched = res.matched
    songIds = res.songIds
  }

  const [rawVideos, webVideos, scRes, yaRes] = await Promise.all([
    ytVideosPromise,
    ytConnected && (ytSongsMatched === 0 || full) ? youtube.searchWebVideos(query).catch(() => [] as youtube.YtSong[]) : Promise.resolve([] as youtube.YtSong[]),
    scCollected ? Promise.resolve([] as soundcloud.ScTrack[]) : scPromise,
    yaPromise,
  ])

  if (ytConnected) {
    const ytVideos = rawVideos.filter((v) => !songIds.has(v.videoId) && (v.duration ?? 0) > 0)
    for (const v of ytVideos) {
      const score = matchCandidateScore(track.title, targetArtists, track.duration, v.title, v.artists, v.duration, v.views, false)
      if (score !== null) {
        strict.push({
          key: `yt:${v.videoId}`,
          kind: 'yt',
          videoId: v.videoId,
          score: TIER_STRICT + score + bonuses.ytVideo,
          label: formatVariantLabel('YouTube Music', v.title, v.artists, v.duration, 'strict'),
        })
      } else {
        const l = matchCandidateScore(track.title, targetArtists, track.duration, v.title, v.artists, v.duration, v.views, true)
        if (l !== null) {
          loose.push({
            key: `yt:${v.videoId}`,
            kind: 'yt',
            videoId: v.videoId,
            score: TIER_LOOSE + l + bonuses.ytVideo,
            label: formatVariantLabel('YouTube Music', v.title, v.artists, v.duration, 'loose'),
          })
        } else {
          const p = popularYouTubeFallbackScore(track.title, targetArtists, track.duration, v.title, v.artists, v.duration, v.views)
          if (p !== null) {
            popular.push({
              key: `yt:${v.videoId}`,
              kind: 'yt',
              videoId: v.videoId,
              score: p,
              label: formatVariantLabel('YouTube', v.title, v.artists, v.duration, 'popular'),
            })
          }
        }
      }
    }

    for (const w of webVideos) {
      const score = matchCandidateScore(track.title, targetArtists, track.duration, w.title, w.artists, w.duration, w.views, false)
      if (score !== null) {
        const targetList = ytSongsMatched === 0 ? strict : loose
        const tierBase = ytSongsMatched === 0 ? TIER_STRICT : TIER_LOOSE
        targetList.push({
          key: `yt:${w.videoId}`,
          kind: 'yt',
          videoId: w.videoId,
          score: tierBase + score + bonuses.ytWeb,
          label: formatVariantLabel('YouTube', w.title, w.artists, w.duration, 'strict'),
        })
      } else {
        const l = matchCandidateScore(track.title, targetArtists, track.duration, w.title, w.artists, w.duration, w.views, true)
        if (l !== null) {
          loose.push({
            key: `yt:${w.videoId}`,
            kind: 'yt',
            videoId: w.videoId,
            score: TIER_LOOSE + l + bonuses.ytWeb,
            label: formatVariantLabel('YouTube', w.title, w.artists, w.duration, 'loose'),
          })
        } else {
          const p = popularYouTubeFallbackScore(track.title, targetArtists, track.duration, w.title, w.artists, w.duration, w.views)
          if (p !== null) {
            popular.push({
              key: `yt:${w.videoId}`,
              kind: 'yt',
              videoId: w.videoId,
              score: p,
              label: formatVariantLabel('YouTube', w.title, w.artists, w.duration, 'popular'),
            })
          }
        }
      }
    }
  }

  if (yaRes) {
    for (const yid of yaRes.tracks.slice(0, 10)) {
      const yt = catalogTracks.get(yid)
      if (!yt || yt.playable === false) continue
      const candArtist = yt.artists.map((a) => a.name).join(', ')
      const score = matchCandidateScore(track.title, targetArtists, track.duration, yt.title, candArtist, yt.duration, undefined, false)
      if (score !== null) {
        strict.push({
          key: yid,
          kind: 'ya',
          track: yt,
          score: TIER_STRICT + score + bonuses.ya,
          label: formatVariantLabel(tr('Яндекс Музыка'), yt.title, candArtist, yt.duration, 'strict'),
        })
      } else {
        const l = matchCandidateScore(track.title, targetArtists, track.duration, yt.title, candArtist, yt.duration, undefined, true)
        if (l !== null) {
          loose.push({
            key: yid,
            kind: 'ya',
            track: yt,
            score: TIER_LOOSE + l + bonuses.ya,
            label: formatVariantLabel(tr('Яндекс Музыка'), yt.title, candArtist, yt.duration, 'loose'),
          })
        }
      }
    }
  }

  if (scConnected && !scCollected) {
    collectSoundCloud(scRes)
  }

  strict.sort((a, b) => b.score - a.score)
  loose.sort((a, b) => b.score - a.score)
  popular.sort((a, b) => b.score - a.score)
  const pool = [...strict, ...loose, ...popular]
  const seen = new Set<string>()
  const candidates = pool.filter((c) => {
    if (seen.has(c.key)) return false
    seen.add(c.key)
    return true
  })
  if (!candidates.length) throw new Error(opts.notFoundError)
  return { candidates, index: 0, failed: new Set() }
}

async function getMatchState(track: Track, opts: MatchOptions, forceFull = false): Promise<MatchState> {
  const existing = resolved.get(track.id)
  if (existing && (!forceFull || !existing.partial)) return existing
  const preferSoundCloud = opts.priority === 'sc' && !!accounts.sc
  if (!forceFull && !preferSoundCloud && (accounts.yt || (await youtube.signedIn().catch(() => false)))) {
    const stored = loadStoredMatches()[track.id]
    if (stored?.videoId) {
      const state: MatchState = {
        candidates: [{ key: `yt:${stored.videoId}`, kind: 'yt', videoId: stored.videoId, score: stored.score, label: stored.label }],
        index: 0,
        failed: existing?.failed ?? new Set(),
        partial: true,
      }
      if (!state.failed.has(`yt:${stored.videoId}`)) {
        resolved.set(track.id, state)
        return state
      }
    }
  }
  const pendingKey = forceFull ? `${track.id}:full` : track.id
  let pending = resolving.get(pendingKey)
  if (!pending) {
    pending = buildMatchState(track, opts, forceFull)
      .then((state) => {
        if (existing?.failed.size) {
          for (const f of existing.failed) state.failed.add(f)
        }
        resolved.set(track.id, state)
        return state
      })
      .finally(() => resolving.delete(pendingKey))
    resolving.set(pendingKey, pending)
  }
  return pending
}

function syntheticTrack(base: Track, cand: Candidate): Track {
  if (cand.kind === 'yt') return { ...base, yt: { videoId: cand.videoId } }
  if (cand.kind === 'sc') {
    return {
      ...base,
      id: `sc:t:${cand.track.id}`,
      sc: { transcodings: cand.track.media?.transcodings ?? [], auth: cand.track.track_authorization },
    }
  }
  return cand.track
}

/** [track]'s sound, from whichever connected service has it: YouTube Music, SoundCloud, Yandex. */
export async function findAudio(track: Track, opts: MatchOptions): Promise<Stream> {
  let state = await getMatchState(track, opts)
  let lastError: unknown = null
  for (let pass = 0; pass < 2; pass++) {
    for (let i = state.index; i < state.candidates.length; i++) {
      const cand = state.candidates[i]
      if (state.failed.has(cand.key)) continue
      state.index = i
      try {
        if (cand.kind === 'yt') {
          const s = await youtube.stream(syntheticTrack(track, cand))
          rememberStoredYtMatch(track.id, cand)
          return s
        }
        if (cand.kind === 'sc') return await soundcloud.stream(syntheticTrack(track, cand))
        return { url: await yandex.stream(syntheticTrack(track, cand)), hls: false }
      } catch (e) {
        lastError = e
        state.failed.add(cand.key)
      }
    }
    if (!state.partial) break
    state = await getMatchState(track, opts, true).catch(() => ({ ...state, partial: false }))
    state.index = 0
  }
  throw lastError instanceof Error ? lastError : new Error(opts.failedError)
}

/** Whether [track]'s current source failed and another may play: the next candidate is set up. */
export function findAudioFailed(track: Track): boolean {
  const state = resolved.get(track.id)
  if (!state) return false
  const current = state.candidates[state.index]
  if (!current) return false
  if (current.kind === 'yt' && youtube.streamFailed(current.videoId)) return true
  state.failed.add(current.key)
  return state.candidates.some((c) => !state.failed.has(c.key)) || !!state.partial
}
