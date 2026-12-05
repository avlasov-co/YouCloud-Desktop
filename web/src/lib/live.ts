// One way for the pages to ask any service: home, search, a set, an artist, the library. The
// design's stand-in items (ids without a service prefix) still answer from lib/mock.ts.

import { tr } from './i18n.svelte'
import { accounts } from './accounts.svelte'
import { artist, defaultCatalog, serviceOf, track, type CatalogContext, type Service, type Track, type TrackSet } from './catalog'
import { desktopHost, proxyBase } from './extension'
import { invalidateServiceHomeCache } from './homeCache'
import * as mock from './mock'
import { clearPageCache, getCachedArtist, getCachedSet, putCachedArtist, putCachedSet } from './pageCache'
import * as applemusic from './services/applemusic'
import * as local from './services/local'
import * as soundcloud from './services/soundcloud'
import * as tidal from './services/tidal'
import * as spotify from './services/spotify'
import * as spotifyNative from './spotifyNative'
import * as yandex from './services/yandex'
import * as youtube from './services/youtube'

export interface Section {
  title: string
  subtitle?: string
  sets: string[]
  /** Songs to play in place, as YouTube Music's "Быстрый выбор". */
  tracks?: string[]
}

// The service keeps its cursor in the callback; pages only append ids and follow what is left.
export interface ResultPage {
  items: string[]
  next?: () => Promise<ResultPage>
}

export type SearchSection = 'tracks' | 'artists' | 'albums' | 'playlists'

export interface SearchResult {
  best?: { type: 'artist' | 'track' | 'album' | 'playlist'; id: string }
  tracks: string[]
  artists: string[]
  albums: string[]
  playlists: string[]
  more?: Partial<Record<SearchSection, () => Promise<ResultPage>>>
}

export interface ArtistPage {
  artist: string
  top: string[]
  moreTop?: () => Promise<ResultPage>
  releases: string[]
  playlists: string[]
  similar: string[]
}

export interface Library {
  liked: string
  likedIds: string[]
  playlists: string[]
  artists: string[]
}

export interface LibraryPage {
  songs: string | null
  collections: string[]
  artists: string[]
  next?: (cat: CatalogContext) => Promise<LibraryPage>
}

export const signedIn = (svc: Service) =>
  svc === 'ti' ? !!accounts.ti : svc === 'sc' ? !!accounts.sc : svc === 'ya' ? !!accounts.ya : svc === 'sp' ? !!accounts.sp : svc === 'am' ? !!accounts.am : svc === 'lo' ? local.hasFiles() : accounts.yt

export async function artistFollowing(id: string): Promise<boolean> {
  if (id.startsWith('sc:u:')) return soundcloud.artistFollowing(id)
  if (id.startsWith('ya:a:')) return yandex.artistFollowing(id)
  if (id.startsWith('yt:a:')) return youtube.artistFollowing(id)
  if (id.startsWith('sp:a:')) return spotify.artistFollowing(id)
  throw new Error(tr('У этого исполнителя нет страницы в сервисе'))
}

export async function setArtistFollowing(id: string, following: boolean): Promise<void> {
  const svc = serviceOf(id)
  if (!svc || !signedIn(svc)) throw new Error(tr('Войди в сервис в Настройках'))
  if (id.startsWith('sc:u:')) await soundcloud.setArtistFollowing(id, following)
  else if (id.startsWith('ya:a:')) await yandex.setArtistFollowing(id, following)
  else if (id.startsWith('yt:a:')) await youtube.setArtistFollowing(id, following)
  else if (id.startsWith('sp:a:')) await spotify.setArtistFollowing(id, following)
  else throw new Error(tr('У этого исполнителя нет страницы в сервисе'))
  window.dispatchEvent(new CustomEvent('yc-artist-follow-changed', { detail: { id, following } }))
}

const unique = <T>(list: T[]): T[] => [...new Set(list)]

/**
 * The pages draw these lists keyed by id and by title, and a repeat throws inside Svelte and leaves
 * the page on its "asking…" forever. Services do repeat: SoundCloud's "Recently Played" names a set
 * once per listen (13 repeats of 20 on one account), and two of its rows can carry the same title
 * here ("Станции", "Чарты"). One row per title, each set and track once.
 */
function tidy(sections: Section[]): Section[] {
  const byTitle = new Map<string, Section>()
  for (const s of sections) {
    const kept = byTitle.get(s.title)
    if (!kept) byTitle.set(s.title, { ...s, sets: [...s.sets], tracks: s.tracks && [...s.tracks] })
    else {
      kept.sets.push(...s.sets)
      if (s.tracks) kept.tracks = [...(kept.tracks ?? []), ...s.tracks]
    }
  }
  return [...byTitle.values()]
    .map((s) => ({ ...s, sets: unique(s.sets), tracks: s.tracks && unique(s.tracks) }))
    .filter((s) => s.sets.length || s.tracks?.length)
}

export async function home(svc: Service, cat: CatalogContext = defaultCatalog): Promise<Section[]> {
  if (svc === 'sc') return tidy(await soundcloud.home(cat))
  if (svc === 'ya') return tidy(await yandex.home(cat))
  if (svc === 'sp') return tidy(await spotify.home(cat))
  if (svc === 'ti') return tidy(await tidal.home(cat))
  if (svc === 'am') return tidy(await applemusic.home(cat))
  if (svc === 'lo') return local.home(cat)
  return tidy(await youtube.home(cat))
}

export async function discovery(svc: Service, cat: CatalogContext): Promise<Section[]> {
  return svc === 'yt' ? tidy(await youtube.home(cat, { includeLibrary: false })) : home(svc, cat)
}

async function fetchRawSet(id: string, cat: CatalogContext = defaultCatalog): Promise<TrackSet> {
  const svc = serviceOf(id)
  if (svc === 'sc') return soundcloud.loadSet(id, cat)
  if (svc === 'ya') return yandex.loadSet(id, cat)
  if (svc === 'yt') return youtube.loadSet(id, cat)
  if (svc === 'sp') return spotify.loadSet(id, cat)
  if (svc === 'ti') return tidal.loadSet(id, cat)
  if (svc === 'am') return applemusic.loadSet(id, cat)
  if (svc === 'lo') return local.loadSet(id, cat)
  return cat.set(id)
}

/** The listener's own files aren't kept in the page cache: their covers are on the app's loopback,
 *  a new address every launch, and their folders change under them. */
const uncached = (id: string) => serviceOf(id) === 'lo'

export async function loadSet(id: string, cat: CatalogContext = defaultCatalog, opts?: { force?: boolean }): Promise<TrackSet> {
  if (uncached(id)) return fetchRawSet(id, cat)
  if (cat === defaultCatalog && !opts?.force) {
    const cached = getCachedSet(id, cat)
    if (cached) {
      if (cached.stale) {
        void fetchRawSet(id, cat)
          .then((fresh) => putCachedSet(fresh, cat))
          .catch(() => {})
      }
      return cached.set
    }
  }
  const set = await fetchRawSet(id, cat)
  if (cat === defaultCatalog) putCachedSet(set, cat)
  return set
}

async function fetchRawArtist(id: string): Promise<ArtistPage> {
  const page = await artistIn(id)
  return { ...page, top: unique(page.top), releases: unique(page.releases), playlists: unique(page.playlists), similar: unique(page.similar) }
}

export async function loadArtist(id: string, opts?: { force?: boolean }): Promise<ArtistPage> {
  if (uncached(id)) return fetchRawArtist(id)
  if (!opts?.force) {
    const cached = getCachedArtist(id, defaultCatalog)
    if (cached) {
      if (cached.stale) {
        void fetchRawArtist(id)
          .then((fresh) => putCachedArtist(fresh, defaultCatalog))
          .catch(() => {})
      }
      return cached.page
    }
  }
  const page = await fetchRawArtist(id)
  putCachedArtist(page, defaultCatalog)
  return page
}

export async function clearAllCaches(): Promise<void> {
  clearPageCache()
  spotify.clearAudioCache()
  await Promise.all((['sc', 'ya', 'yt', 'sp'] as Service[]).map((s) => invalidateServiceHomeCache(s).catch(() => {})))
}

async function artistIn(id: string): Promise<ArtistPage> {
  const svc = serviceOf(id)
  if (svc === 'sc') return soundcloud.loadArtist(id)
  if (svc === 'ya') return yandex.loadArtist(id)
  if (svc === 'yt') {
    if (!id.startsWith('yt:a:')) throw new Error(tr('У этого исполнителя нет страницы на YouTube Music'))
    return youtube.loadArtist(id)
  }
  if (svc === 'sp') {
    if (!id.startsWith('sp:a:')) throw new Error(tr('У этого исполнителя нет страницы в Spotify'))
    return spotify.loadArtist(id)
  }
  if (svc === 'ti') return tidal.loadArtist(id)
  if (svc === 'am') return applemusic.loadArtist(id)
  if (svc === 'lo') return local.loadArtist(id)
  return {
    artist: id,
    top: mock.tracksOfArtist(id).map((t) => t.id),
    releases: mock.releasesOf(id).map((s) => s.id),
    playlists: [],
    similar: mock.similarTo(id).map((a) => a.id),
  }
}

const tidyResult = (r: SearchResult): SearchResult => ({
  ...r,
  tracks: unique(r.tracks),
  artists: unique(r.artists),
  albums: unique(r.albums),
  playlists: unique(r.playlists),
})

export async function search(svc: Service, q: string): Promise<SearchResult> {
  return tidyResult(await searchIn(svc, q))
}

async function searchIn(svc: Service, q: string): Promise<SearchResult> {
  if (svc === 'sc') {
    const r = await soundcloud.search(q)
    // SoundCloud has no "best": an artist named like the query, otherwise the first track.
    const named = r.artists.find((a) => sameName(q, artist(a).name))
    return { ...r, best: named ? { type: 'artist', id: named } : r.tracks[0] ? { type: 'track', id: r.tracks[0] } : undefined }
  }
  if (svc === 'ya') return yandex.search(q)
  if (svc === 'sp') return spotify.search(q)
  if (svc === 'ti') return tidal.search(q)
  if (svc === 'am') return applemusic.search(q)
  if (svc === 'lo') return local.search(q)
  return youtube.search(q)
}

function sameName(q: string, name: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
  return norm(name) === norm(q)
}

export interface LibraryOptions {
  strict?: boolean
  onPartial?: () => void
}

export async function library(svc: Service, cat: CatalogContext = defaultCatalog, opts: LibraryOptions = {}): Promise<Library> {
  const l =
    svc === 'sc'
      ? await soundcloud.library(cat, opts)
      : svc === 'ya'
        ? await yandex.library(cat, opts)
        : svc === 'sp'
          ? await spotify.library(cat, opts)
          : svc === 'am'
            ? await applemusic.library(cat, opts)
            : svc === 'ti'
              ? await tidal.library(cat, opts)
              : svc === 'lo'
                ? await local.library(cat, opts)
                : await youtube.library(cat, opts)
  return { ...l, likedIds: unique(l.likedIds), playlists: unique(l.playlists), artists: unique(l.artists) }
}

export async function libraryPage(svc: Service, cat: CatalogContext): Promise<LibraryPage> {
  if (svc === 'sp') return spotify.libraryPage(cat)
  if (svc === 'ti') return tidal.libraryPage(cat)
  if (svc === 'am') return applemusic.libraryPage(cat)
  const saved = await library(svc, cat, { strict: true })
  return { songs: saved.liked, collections: saved.playlists, artists: saved.artists }
}

export async function setLiked(t: Track, liked: boolean): Promise<void> {
  if (t.service === 'sc' && t.sc) return soundcloud.setLiked(t, liked)
  if (t.service === 'ya' && t.ya) return yandex.setLiked(t, liked)
  if (t.service === 'sp' && t.sp) return spotify.setLiked(t, liked)
  if (t.service === 'ti' && t.ti) return tidal.setLiked(t, liked)
  if (t.yt) return youtube.setLiked(t, liked)
}

/**
 * Tells [t]'s service it isn't liked, where the service hears that and the listener is signed in
 * there: Yandex's «Не рекомендовать», YouTube Music's thumb down. False where it can't — SoundCloud
 * has no dislike.
 */
export function dislike(t: Track): Promise<void> | false {
  if (!signedIn(t.service)) return false
  if (t.service === 'ya' && t.ya) return yandex.dislike(t)
  if (t.service === 'yt' && t.yt) return youtube.dislike(t)
  return false
}

/** Where a track's sound is; [hls], an HLS playlist; [live], a broadcast's, with no length or end;
 *  [bridge], its playlist and pieces fetched through the extension (see hlsBridge.ts); [next], the
 *  other way to get sound for this track, tried when this one fails; [quality], what the service
 *  says it actually sent for this track — a badge may only claim what is in here, never what the
 *  catalog offered, because a stream is often stepped down from what was asked for. */
export type Stream = { url: string; hls: boolean; live?: boolean; bridge?: boolean; preview?: boolean; next?: () => Promise<Stream>; quality?: StreamQuality }

/** What came back with the sound itself, as opposed to what the catalog said a track could be. */
export type StreamQuality = { lossless: boolean; label: string; bitrate?: number; sampleRate?: number; bitDepth?: number }

/** Spotify and Apple Music are played by the desktop app itself, not by the page. */
export function usesDesktopProvider(t?: Track): boolean {
  return !!t && (t.service === 'sp' || t.service === 'am') && desktopHost()
}

/** Where the track's sound is, or null for the design's stand-in tracks, which have none. */
export async function stream(t: Track): Promise<Stream | null> {
  if (usesDesktopProvider(t)) {
    if (t.service === 'am') throw new Error(tr('Воспроизведение Apple Music без потерь пока недоступно в этом приложении'))
    const id = t.sp?.id
    if (!id || !/^[a-z\d]{22}$/i.test(id)) throw new Error(tr('У трека нет действительного идентификатора Spotify'))
    // The app decrypts Spotify's own file and serves it from its loopback. Where it cannot — a free
    // account has no stream an app may play, or Spotify has no file this webview plays — the sound
    // matched through the other services is tried next, exactly as before the built-in client.
    // A known free account goes straight to the matcher: asking would only cost the listener a
    // stall at the start of every track.
    if (spotifyNative.worthTrying(id)) {
      return { url: `${proxyBase()}/sp/${id}`, hls: false, next: () => spotify.stream(t) }
    }
    return spotify.stream(t)
  }
  if (t.sc) return soundcloud.stream(t)
  if (t.ya) return { url: await yandex.stream(t), hls: false }
  if (t.sp) return spotify.stream(t)
  if (t.ti) return tidal.stream(t)
  if (t.am) return applemusic.stream(t)
  if (t.lo) return local.stream(t)
  if (t.yt) return youtube.stream(t)
  return null
}

/** [t]'s stream wouldn't play: true when the service has another way to give it, tried next time. */
export function streamFailed(t: Track): boolean {
  if (usesDesktopProvider(t)) return false
  if (t.sp) return spotify.streamFailed(t)
  if (t.ti) return tidal.streamFailed(t)
  if (t.am) return applemusic.streamFailed(t)
  return t.yt ? youtube.streamFailed(t.yt.videoId) : false
}

/** Tracks that go on after [t] when its queue runs out: SoundCloud's related, YouTube's up next. */
export async function relatedTo(t: Track): Promise<string[]> {
  if (t.sc) return soundcloud.related(t)
  if (t.sp) return spotify.related(t)
  if (t.ti) return tidal.related(t)
  if (t.am) return applemusic.related(t)
  if (t.yt) return (await youtube.radio(t)).filter((id) => id !== t.id)
  return []
}

export { track }
