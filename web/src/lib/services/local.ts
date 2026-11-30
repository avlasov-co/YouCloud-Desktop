// The listener's own music files, in the desktop app (lib/extension.ts: hostCan('local')). The app
// indexes the folders they add (desktop/src-tauri/src/local_music.rs) and plays each file from its
// loopback by id; here the index becomes the catalog: every file («Мои файлы», lo:all), albums in
// disc/track order, artists. Nothing is asked of any service.

import { tr } from '../i18n.svelte'
import { colorFor, defaultCatalog, type CatalogContext, type Track, type TrackSet } from '../catalog'
import { extensionCall, proxyBase } from '../extension'
import type { ArtistPage, LibraryOptions, SearchResult, Section, Stream } from '../live'

export const ALL_ID = 'lo:all'
const RECENT = 24

/** A file as the app's index gives it. */
type Raw = {
  id: string
  title: string
  artists: string[]
  album: string
  albumArtist: string | null
  trackNo: number | null
  discNo: number | null
  year: number | null
  duration: number
  added: number
  art: boolean
}

let index: Promise<Raw[]> | null = null
/** How many files the app has: known after the first look (live.signedIn). */
let count = 0

/** The app's index changed (a folder added, removed, rescanned): asked again next time. */
export function invalidate() {
  index = null
}

export const hasFiles = () => count > 0

function files(): Promise<Raw[]> {
  index ??= extensionCall<{ tracks: Raw[] }>('lo-library', 30_000).then(
    (r) => {
      count = r.tracks.length
      return r.tracks
    },
    (e) => {
      index = null
      throw e
    },
  )
  return index
}

const fold = (s: string) =>
  s
    .toLowerCase()
    .replace(/ё/g, 'е')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')

/** An album's id: its artist and title, the same for every file of it. */
function albumId(r: Raw): string {
  const key = fold(`${r.albumArtist ?? r.artists[0] ?? ''}|${r.album}`)
  let h = 0x811c9dc5
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193) >>> 0
  return `lo:al:${h.toString(16).padStart(8, '0')}`
}

const art = (r: Raw) => (r.art ? `${proxyBase()}/lo-art/${r.id}` : null)
const order = (a: Raw, b: Raw) =>
  fold(a.albumArtist ?? a.artists[0] ?? '').localeCompare(fold(b.albumArtist ?? b.artists[0] ?? '')) ||
  fold(a.album).localeCompare(fold(b.album)) ||
  (a.discNo ?? 1) - (b.discNo ?? 1) ||
  (a.trackNo ?? 1e6) - (b.trackNo ?? 1e6) ||
  fold(a.title).localeCompare(fold(b.title))

function putTrack(r: Raw, cat: CatalogContext): string {
  const t: Track = {
    id: r.id,
    service: 'lo',
    title: r.title,
    artists: r.artists.map((name) => ({ id: `lo:a:${name}`, name })),
    duration: r.duration,
    cover: art(r),
    color: colorFor(albumId(r)),
    album: { id: albumId(r), title: r.album },
    lo: { id: r.id },
  }
  return cat.putTrack(t)
}

/** Everything in the catalog: tracks, albums, artists. The albums, in order. */
async function load(cat: CatalogContext): Promise<{ all: Raw[]; albums: Map<string, Raw[]> }> {
  const all = [...(await files())].sort(order)
  const albums = new Map<string, Raw[]>()
  for (const r of all) {
    putTrack(r, cat)
    const id = albumId(r)
    albums.set(id, [...(albums.get(id) ?? []), r])
    for (const name of r.artists) {
      const aid = `lo:a:${name}`
      if (!cat.artists.has(aid)) cat.putArtist({ id: aid, name, service: 'lo', color: colorFor(aid), image: null })
    }
  }
  for (const [id, list] of albums) {
    const first = list[0]
    const s: TrackSet = {
      id,
      kind: 'album',
      service: 'lo',
      title: first.album || tr('Без альбома'),
      subtitle: first.albumArtist ?? first.artists[0] ?? tr('Неизвестный исполнитель'),
      cover: art(list.find((r) => r.art) ?? first),
      color: colorFor(id),
      tracks: list.map((r) => r.id),
      loaded: true,
      total: list.length,
      year: first.year ?? undefined,
    }
    cat.putSet(s)
  }
  cat.putSet({ id: ALL_ID, kind: 'liked', service: 'lo', title: tr('Мои файлы'), subtitle: tr('На этом компьютере'), color: '#607d8b', cover: null, tracks: all.map((r) => r.id), loaded: true, total: all.length })
  return { all, albums }
}

export async function home(cat: CatalogContext = defaultCatalog): Promise<Section[]> {
  const { all, albums } = await load(cat)
  if (!all.length) return []
  const recent = [...all].sort((a, b) => b.added - a.added).slice(0, RECENT)
  return [
    { title: tr('Недавно добавленные'), sets: [], tracks: recent.map((r) => r.id) },
    { title: tr('Альбомы'), sets: [...albums.keys()] },
  ]
}

export async function library(cat: CatalogContext = defaultCatalog, _opts: LibraryOptions = {}) {
  const { all, albums } = await load(cat)
  const artists = [...new Set(all.flatMap((r) => r.artists))].map((n) => `lo:a:${n}`)
  return { liked: ALL_ID, likedIds: all.map((r) => r.id), playlists: [...albums.keys()], artists }
}

export async function loadSet(id: string, cat: CatalogContext = defaultCatalog): Promise<TrackSet> {
  await load(cat)
  const s = cat.sets.get(id)
  if (!s) throw new Error(tr('Этого альбома больше нет в папках'))
  return s
}

export async function loadArtist(id: string, cat: CatalogContext = defaultCatalog): Promise<ArtistPage> {
  const { all, albums } = await load(cat)
  const name = id.slice('lo:a:'.length)
  const top = all.filter((r) => r.artists.includes(name)).map((r) => r.id)
  const releases = [...albums.entries()].filter(([, list]) => list.some((r) => r.artists.includes(name) || r.albumArtist === name)).map(([aid]) => aid)
  return { artist: id, top, releases, playlists: [], similar: [] }
}

export async function search(q: string, cat: CatalogContext = defaultCatalog): Promise<SearchResult> {
  const { all, albums } = await load(cat)
  const want = fold(q.trim())
  const has = (s: string | null | undefined) => !!s && fold(s).includes(want)
  return {
    tracks: all.filter((r) => has(r.title) || r.artists.some(has) || has(r.album)).map((r) => r.id),
    albums: [...albums.entries()].filter(([, list]) => has(list[0].album) || has(list[0].albumArtist ?? list[0].artists[0])).map(([id]) => id),
    artists: [...new Set(all.flatMap((r) => r.artists))].filter(has).map((n) => `lo:a:${n}`),
    playlists: [],
  }
}

export async function stream(t: Track): Promise<Stream> {
  return { url: `${proxyBase()}/lo/${t.lo?.id ?? t.id}`, hls: false }
}
