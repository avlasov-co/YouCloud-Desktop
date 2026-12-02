// Apple Music through the desktop app (lib/extension.ts: hostCan('am')). The page asks
// api.music.apple.com only; the app signs each request — with the listener's own developer token
// and the Music User Token MusicKit gave, or the web player's token with their media-user-token —
// so this module holds just a user token or the app's handle for one (accounts.am.token).
// Metadata, the library, search and home come from Apple; Apple's audio is DRM'd, so a song plays
// by a match on another service (services/audioMatch.ts), as Spotify's do — with its ISRC when
// Apple gives one.

import { tr } from '../i18n.svelte'
import { accounts, setAppleMusic } from '../accounts.svelte'
import { colorFor, defaultCatalog, type ArtistRef, type CatalogContext, type SetKind, type Track, type TrackSet } from '../catalog'
import { extensionFetch } from '../extension'
import type { ArtistPage, LibraryOptions, LibraryPage, SearchResult, Section, Stream } from '../live'
import { HttpError } from '../net'
import { clearMatchCache, findAudio, findAudioFailed, type MatchOptions } from './audioMatch'
import { getSpotifyAudioPriority } from './spotify'

const API = 'https://api.music.apple.com'
const PAGE = 100
/** As much of the library as one opening reads, as Spotify's likes. */
const LIBRARY_MAX = 500
const SEARCH_LIMIT = 25
const ART = 300
const COLOR = '#fa2d48'

export const LIBRARY_ID = 'am:library'

/** Apple refused the user token: signed out. */
const signedOut = () => new Error(tr('Apple Music: вход истёк — войди снова в Настройках'))

async function api<T>(path: string): Promise<T> {
  const headers: Record<string, string> = {}
  const token = accounts.am?.token
  const session = accounts.amSession
  if (token) headers['music-user-token'] = token
  const url = API + path
  const r = await extensionFetch(url, { headers })
  if (path.startsWith('/v1/me/')) {
    if (accounts.amSession !== session) throw new Error(tr('Аккаунт изменился: повтори действие'))
    if (r.status === 401 || r.status === 403) {
      setAppleMusic(null, session)
      throw signedOut()
    }
  }
  if (!r.ok) throw new HttpError(r.status, await r.text(), url)
  return (await r.json()) as T
}

/** The listener's storefront ('es', 'us'…): asked once, kept with the account. */
async function storefront(): Promise<string> {
  const known = accounts.am?.storefront
  if (known) return known
  const session = accounts.amSession
  const data = await api<{ data?: { id?: string }[] }>('/v1/me/storefront')
  const sf = data.data?.[0]?.id
  if (!sf) throw new Error(tr('Apple Music не назвал страну магазина'))
  if (accounts.am) setAppleMusic({ ...accounts.am, storefront: sf }, session)
  return sf
}

// ------------------------------------------------------------------------------------- mapping

type Item = { id: string; type: string; attributes?: any; relationships?: any; views?: any }

const art = (a: any): string | null => (typeof a?.artwork?.url === 'string' ? a.artwork.url.replace('{w}', String(ART)).replace('{h}', String(ART)) : null)
const seconds = (ms: unknown) => (typeof ms === 'number' && ms > 0 ? Math.round(ms / 1000) : 0)

function artistsOf(item: Item): ArtistRef[] {
  const name: string = item.attributes?.artistName ?? ''
  const ids: Item[] = item.relationships?.artists?.data ?? []
  if (ids.length === 1) return [{ id: `am:a:${ids[0].id}`, name }]
  return name ? [{ id: `am:an:${name}`, name }] : []
}

/** A catalog song, or a library song: in the catalog (its catalogId, and the catalog's own data when
 *  included) or only in the library (an upload, a purchase), matched without an ISRC. */
function putSong(item: Item, cat: CatalogContext): string {
  const libraryOnly = item.type === 'library-songs' && !item.attributes?.playParams?.catalogId
  const catalogItem: Item | undefined = item.type === 'library-songs' ? item.relationships?.catalog?.data?.[0] : item
  const a = catalogItem?.attributes ?? item.attributes ?? {}
  const appleId = libraryOnly ? item.id : (catalogItem?.id ?? item.attributes?.playParams?.catalogId ?? item.id)
  const id = libraryOnly ? `am:lt:${appleId}` : `am:t:${appleId}`
  const t: Track = {
    id,
    service: 'am',
    title: a.name ?? tr('Без названия'),
    artists: artistsOf(catalogItem ?? item),
    duration: seconds(a.durationInMillis),
    cover: art(a) ?? art(item.attributes),
    color: colorFor(id),
    album: a.albumName ? { id: `am:alname:${a.albumName}`, title: a.albumName } : undefined,
    explicit: a.contentRating === 'explicit',
    link: a.url,
    am: { id: appleId, catalog: !libraryOnly, ...(a.isrc ? { isrc: a.isrc } : {}) },
  }
  return cat.putTrack(t)
}

const SET_PREFIX: Record<string, [string, SetKind]> = {
  albums: ['am:al:', 'album'],
  'library-albums': ['am:lal:', 'album'],
  playlists: ['am:p:', 'playlist'],
  'library-playlists': ['am:lp:', 'playlist'],
  stations: ['am:st:', 'station'],
}

function putSetItem(item: Item, cat: CatalogContext): string | null {
  const kind = SET_PREFIX[item.type]
  if (!kind) return null
  const a = item.attributes ?? {}
  const id = kind[0] + item.id
  const s: TrackSet = {
    id,
    kind: kind[1],
    service: 'am',
    title: a.name ?? tr('Без названия'),
    subtitle: a.artistName ?? a.curatorName ?? 'Apple Music',
    cover: art(a),
    color: colorFor(id),
    tracks: [],
    total: a.trackCount,
    link: a.url,
  }
  return cat.putSet(s)
}

function putArtistItem(item: Item, cat: CatalogContext): string {
  const id = `am:a:${item.id}`
  return cat.putArtist({ id, name: item.attributes?.name ?? '', service: 'am', image: art(item.attributes), color: colorFor(id), link: item.attributes?.url })
}

function finish(cat: CatalogContext, s: Omit<TrackSet, 'loaded'>): TrackSet {
  cat.putSet({ ...s, loaded: true })
  return cat.set(s.id)
}

// ------------------------------------------------------------------------------------- reading

export async function home(cat: CatalogContext = defaultCatalog): Promise<Section[]> {
  // Signed out, Apple has nothing personal to show: no request at all.
  if (!accounts.am) return []
  const [recs, recent] = await Promise.all([
    api<{ data?: Item[] }>('/v1/me/recommendations?limit=10').catch(() => ({ data: [] as Item[] })),
    api<{ data?: Item[] }>('/v1/me/recent/played?limit=10').catch(() => ({ data: [] as Item[] })),
  ])
  const sections: Section[] = []
  for (const r of recs.data ?? []) {
    const sets = (r.relationships?.contents?.data ?? []).map((i: Item) => putSetItem(i, cat)).filter(Boolean) as string[]
    if (sets.length) sections.push({ title: r.attributes?.title?.stringForDisplay ?? tr('Для тебя'), sets })
  }
  const played = (recent.data ?? []).map((i) => putSetItem(i, cat)).filter(Boolean) as string[]
  if (played.length) sections.push({ title: tr('Недавно слушал'), sets: played })
  return sections
}

function savedSongs(): TrackSet {
  return { id: LIBRARY_ID, kind: 'liked', service: 'am', title: tr('Песни'), subtitle: 'Apple Music', color: COLOR, cover: null, tracks: [] }
}

async function loadLibrary(cat: CatalogContext): Promise<TrackSet> {
  const ids: string[] = []
  let total = Infinity
  for (let offset = 0; offset < Math.min(total, LIBRARY_MAX); offset += PAGE) {
    const page = await api<{ data?: Item[]; meta?: { total?: number } }>(`/v1/me/library/songs?limit=${PAGE}&offset=${offset}&include=catalog`)
    total = page.meta?.total ?? 0
    const items = page.data ?? []
    ids.push(...items.map((i) => putSong(i, cat)))
    if (items.length === 0) break
  }
  return finish(cat, { ...savedSongs(), title: tr('Медиатека'), tracks: ids, total: Number.isFinite(total) ? total : ids.length })
}

export async function loadSet(id: string, cat: CatalogContext = defaultCatalog): Promise<TrackSet> {
  if (id === LIBRARY_ID) return loadLibrary(cat)
  const known = cat.sets.get(id)
  const songs = (list: Item[] | undefined) => (list ?? []).filter((i) => /songs$/.test(i.type)).map((i) => putSong(i, cat))
  const local = id.startsWith('am:lp:') || id.startsWith('am:lal:')
  if (local) {
    const kind = id.startsWith('am:lp:') ? 'playlists' : 'albums'
    const raw = id.slice(id.indexOf(':', 3) + 1)
    const page = await api<{ data?: Item[] }>(`/v1/me/library/${kind}/${encodeURIComponent(raw)}/tracks?limit=${PAGE}&include=catalog`)
    return finish(cat, { ...(known ?? base(id)), tracks: songs(page.data) })
  }
  const kinds: Record<string, string> = { 'am:al:': 'albums', 'am:p:': 'playlists', 'am:st:': 'stations' }
  const prefix = Object.keys(kinds).find((p) => id.startsWith(p))
  if (!prefix) throw new Error(tr('Apple Music не знает такой подборки'))
  const sf = await storefront()
  const data = await api<{ data?: Item[] }>(`/v1/catalog/${sf}/${kinds[prefix]}/${encodeURIComponent(id.slice(prefix.length))}?include=tracks`)
  const item = data.data?.[0]
  if (!item) throw new Error(tr('Apple Music не нашёл подборку'))
  putSetItem(item, cat)
  return finish(cat, { ...cat.set(id), tracks: songs(item.relationships?.tracks?.data) })
}

const base = (id: string): Omit<TrackSet, 'loaded'> => ({ id, kind: 'playlist', service: 'am', title: 'Apple Music', subtitle: 'Apple Music', color: colorFor(id), tracks: [], cover: null })

export async function loadArtist(id: string, cat: CatalogContext = defaultCatalog): Promise<ArtistPage> {
  if (!id.startsWith('am:a:')) throw new Error(tr('У этого исполнителя нет страницы в Apple Music'))
  const sf = await storefront()
  const data = await api<{ data?: Item[] }>(`/v1/catalog/${sf}/artists/${encodeURIComponent(id.slice(5))}?views=top-songs,full-albums,similar-artists`)
  const a = data.data?.[0]
  if (!a) throw new Error(tr('Apple Music не нашёл исполнителя'))
  putArtistItem(a, cat)
  const view = (name: string): Item[] => a.views?.[name]?.data ?? []
  return {
    artist: id,
    top: view('top-songs').map((i) => putSong(i, cat)),
    releases: view('full-albums').map((i) => putSetItem(i, cat)).filter(Boolean) as string[],
    playlists: [],
    similar: view('similar-artists').map((i) => putArtistItem(i, cat)),
  }
}

export async function search(q: string, cat: CatalogContext = defaultCatalog): Promise<SearchResult> {
  const sf = await storefront()
  const params = new URLSearchParams({ term: q, types: 'songs,albums,artists,playlists', limit: String(SEARCH_LIMIT) })
  const data = await api<{ results?: Record<string, { data?: Item[] }> }>(`/v1/catalog/${sf}/search?${params}`)
  const r = data.results ?? {}
  return {
    tracks: (r.songs?.data ?? []).map((i) => putSong(i, cat)),
    albums: (r.albums?.data ?? []).map((i) => putSetItem(i, cat)).filter(Boolean) as string[],
    artists: (r.artists?.data ?? []).map((i) => putArtistItem(i, cat)),
    playlists: (r.playlists?.data ?? []).map((i) => putSetItem(i, cat)).filter(Boolean) as string[],
  }
}

export async function library(cat: CatalogContext = defaultCatalog, opts: LibraryOptions = {}) {
  let playlists: string[] = []
  const likes = await loadLibrary(cat)
  try {
    const data = await api<{ data?: Item[] }>(`/v1/me/library/playlists?limit=${PAGE}`)
    playlists = (data.data ?? []).map((i) => putSetItem(i, cat)).filter(Boolean) as string[]
  } catch (e) {
    if (opts.strict) throw e
    opts.onPartial?.()
  }
  return { liked: likes.id, likedIds: likes.tracks, playlists, artists: [] as string[] }
}

function nextOffset(next: string | undefined, path: string, offset: number): number | undefined {
  if (!next) return
  const url = new URL(next, API)
  const value = url.searchParams.get('offset')
  if (url.origin !== API || url.pathname !== path || !value || !/^\d+$/.test(value)) return
  const start = Number(value)
  if (Number.isSafeInteger(start) && start > offset) return start
}

async function libraryCollections(kind: 'playlists' | 'albums', offset: number | undefined, cat: CatalogContext) {
  if (offset === undefined) return { ids: [], next: undefined }
  const path = `/v1/me/library/${kind}`
  const data = await api<{ data?: Item[]; next?: string }>(`${path}?limit=${PAGE}${offset ? `&offset=${offset}` : ''}`)
  const ids = (data.data ?? []).map((item) => putSetItem(item, cat)).filter((id) => id !== null)
  return { ids, next: nextOffset(data.next, path, offset) }
}

async function collectionPage(cat: CatalogContext, playlistOffset?: number, albumOffset?: number): Promise<LibraryPage> {
  const [playlists, albums] = await Promise.all([
    libraryCollections('playlists', playlistOffset, cat),
    libraryCollections('albums', albumOffset, cat),
  ])
  return {
    songs: null,
    collections: [...new Set([...playlists.ids, ...albums.ids])],
    artists: [],
    next: playlists.next !== undefined || albums.next !== undefined
      ? (target) => collectionPage(target, playlists.next, albums.next)
      : undefined,
  }
}

export async function libraryPage(cat: CatalogContext): Promise<LibraryPage> {
  return { ...await collectionPage(cat, 0, 0), songs: cat.putSet(savedSongs()) }
}

/** What a music.apple.com link points at: a song (an album link with ?i=), an album, a playlist, an artist. */
export async function resolve(link: string): Promise<{ kind: 'track' | 'set' | 'artist'; id: string } | null> {
  const url = new URL(link)
  const parts = url.pathname.split('/').filter(Boolean)
  // /<storefront>/<kind>/<slug>/<id>; the slug is sometimes left out.
  const [, kind] = parts
  const last = parts[parts.length - 1]
  if (!kind || !last || parts.length < 3) return null
  const song = url.searchParams.get('i') ?? (kind === 'song' ? last : null)
  if (song) return { kind: 'track', id: `am:t:${song}` }
  if (kind === 'album') return { kind: 'set', id: `am:al:${last}` }
  if (kind === 'playlist') return { kind: 'set', id: `am:p:${last}` }
  if (kind === 'artist') return { kind: 'artist', id: `am:a:${last}` }
  return null
}

export async function related(_t: Track): Promise<string[]> {
  return []
}

/** Whether the user token still works: a refused one signs out (api). */
export async function checkSession(): Promise<void> {
  if (accounts.am) await storefront().then(() => api('/v1/me/storefront'))
}

/** Signed in: the storefront (and with it, that the token works). */
export async function account(): Promise<{ storefront: string }> {
  return { storefront: await storefront() }
}

// ---------------------------------------------------------------------------------------- audio

const matchOptions = (track: Track): MatchOptions => ({
  noSourcesError: tr('Подключи YouTube Music, SoundCloud или Яндекс Музыку в Настройках, чтобы слушать треки Apple Music'),
  notFoundError: tr('Apple Music: не нашёл, где послушать «%s»', track.title),
  failedError: tr('Не удалось включить трек Apple Music'),
  priority: getSpotifyAudioPriority(),
  isrc: track.am?.isrc,
})

export const stream = (track: Track): Promise<Stream> => findAudio(track, matchOptions(track))
export const streamFailed = (track: Track): boolean => findAudioFailed(track)
export const clearAudioCache = (): void => clearMatchCache()
