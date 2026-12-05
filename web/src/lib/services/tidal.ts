// Tidal, with its lossless audio.
//
// Sign-in is Tidal's own OAuth 2.0 with PKCE, the flow Tidal describes for an app that has no
// server of its own: the app makes a random verifier, turns it into a challenge, sends the listener
// to Tidal with the challenge, and swaps the code that comes back for a token — the verifier proves
// it was the same app that started. Nothing of the listener's password is ever seen here.
//
// The client id is public in Tidal's own web player, but a public id is Tidal's to retire, so the
// listener can put their own in Settings (Tidal registers them at developer.tidal.com) and the app
// keeps working whichever way that goes.
//
// What plays is chosen by quality: Tidal says what each track is available as, and a FLAC with a
// sample rate and bit depth is lossless. The stream URL it hands back is signed and short-lived, so
// it is asked for when the track is wanted rather than kept.

import { tr } from '../i18n.svelte'
import { accounts, setTidal } from '../accounts.svelte'
import { colorFor, defaultCatalog, type ArtistRef, type CatalogContext, type SetKind, type Track, type TrackSet } from '../catalog'
import { HttpError, request } from '../net'
import type { ArtistPage, LibraryOptions, LibraryPage, SearchResult, Section, Stream } from '../live'

const AUTH = 'https://auth.tidal.com/protocol/openid-connect'
const API = 'https://api.tidal.com/v2'
const OLD_API = 'https://api.tidal.com/v1'
const COLOR = '#ffd120'
const PAGE = 50
const LIBRARY_MAX = 500
const SEARCH_LIMIT = 20

/** Tidal's web player ships this id in the open; it can be replaced in Settings if Tidal retires it. */
export const DEFAULT_CLIENT_ID = 'zU9XV3FJrFvzrwlY'
const SCOPES = 'openid offline_access user_id profile'

export const LIBRARY_ID = 'ti:library'

const signedOut = () => new Error(tr('Tidal: вход истёк — войди снова в Настройках'))

// --------------------------------------------------------------------------------------- signing in

/** The random half of PKCE: kept here for as long as the sign-in is in the air. */
let verifier: string | null = null

const random = (bytes: number) => {
  const a = new Uint8Array(bytes)
  crypto.getRandomValues(a)
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('')
}

/** PKCE's challenge: the base64url of the SHA-256 of the verifier. */
async function challenge(plain: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(plain))
  return btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** Where to send the listener to allow YouCloud. [redirect] is where Tidal brings them back to. */
export async function authUrl(used: string = clientId(), redirect = 'https://tidal.com/complete'): Promise<string> {
  verifier = random(32)
  const p = new URLSearchParams({
    response_type: 'code',
    client_id: used,
    redirect_uri: redirect,
    scope: SCOPES,
    state: random(8),
    code_challenge: await challenge(verifier),
    code_challenge_method: 'S256',
  })
  return `${AUTH}/auth?${p}`
}

/**
 * The address Tidal sent the listener back to, read for the code it carries. Tidal puts the code on
 * the query and the state we sent, so a pasted address is as good as one the app caught itself.
 */
export function codeFrom(link: string): string {
  const url = new URL(link.trim())
  const code = url.searchParams.get('code')
  if (!code) throw new Error(tr('Tidal: в ссылке нет кода'))
  return code
}

/** The code Tidal sent back, turned into a token. The verifier is what makes this unforgeable. */
export async function exchange(code: string, used: string = clientId(), redirect = 'https://tidal.com/complete'): Promise<void> {
  const body = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirect, client_id: used, code_verifier: verifier ?? '' })
  const r = await request(`${AUTH}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: body.toString() })
  const t = (await r.json()) as { access_token?: string; refresh_token?: string; expires_in?: number }
  if (!t.access_token) throw new Error(tr('Tidal не выдал токен'))
  setTidal({
    token: t.access_token,
    refresh: t.refresh_token ?? '',
    expiresAt: Date.now() + (t.expires_in ?? 1800) * 1000,
    clientId: used,
  })
  verifier = null
}

/** A token that has run out, traded for a fresh one. Tidal gives a refresh token that lasts. */
export async function refresh(): Promise<boolean> {
  const a = accounts.ti
  if (!a?.refresh) return false
  try {
    const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: a.refresh, client_id: a.clientId || clientId() })
    const r = await request(`${AUTH}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: body.toString() })
    const t = (await r.json()) as { access_token?: string; refresh_token?: string; expires_in?: number }
    if (!t.access_token) return false
    setTidal({ ...a, token: t.access_token, refresh: t.refresh_token || a.refresh, expiresAt: Date.now() + (t.expires_in ?? 1800) * 1000 })
    return true
  } catch {
    return false
  }
}

const clientId = () => accounts.ti?.clientId || DEFAULT_CLIENT_ID

async function api<T>(path: string, init: { method?: string; body?: string } = {}): Promise<T> {
  const a = accounts.ti
  if (!a) throw signedOut()
  if (a.expiresAt - Date.now() < 60_000) await refresh()
  const url = path.startsWith('http') ? path : API + path
  const r = await request(url, {
    ...init,
    headers: { authorization: `Bearer ${accounts.ti?.token}`, accept: 'application/json' },
  })
  if (r.status === 401) {
    setTidal(null)
    throw signedOut()
  }
  if (!r.ok) throw new HttpError(r.status, await r.text(), url)
  return (await r.json()) as T
}

// --------------------------------------------------------------------------------------- what plays

/** Tidal's own names for what a track is available as; anything with a bit depth is lossless. */
export interface Quality {
  mode: string
  bitrate?: number
  sampleRate?: number
  bitDepth?: number
  lossless: boolean
  /** "HI_RES_LOSSLESS" and the like, for what the badge says. */
  label: string
}

export function bestQuality(modes: string[] | undefined, manifest: { bitDepth?: number; sampleRate?: number; audioMode?: string; mimeType?: string } = {}): Quality {
  const list = modes ?? []
  // A manifest's own word about the file it sent outranks the list of modes: a hi-res ask that came
  // back as a plain FLAC has to be reported as the FLAC that was sent, not as the ask. So a stream
  // passes only what the manifest said about itself (see `stream`), while a catalog page, which has
  // no file to read yet, passes the modes Tidal offered.
  const flac = /^FLAC/i.test(manifest.audioMode ?? '') || /flac/i.test(manifest.mimeType ?? '')
  const hiRes = list.includes('HI_RES_LOSSLESS') || (flac && ((manifest.bitDepth ?? 16) > 16 || (manifest.sampleRate ?? 0) > 48_000))
  if (hiRes) {
    return {
      mode: 'HI_RES_LOSSLESS',
      sampleRate: manifest.sampleRate,
      bitDepth: manifest.bitDepth,
      lossless: true,
      label: manifest.bitDepth && manifest.sampleRate ? `${manifest.bitDepth}-бит / ${Math.round((manifest.sampleRate ?? 0) / 1000)} кГц` : 'Hi-Res FLAC',
    }
  }
  if (flac || list.includes('LOSSLESS')) return { mode: 'LOSSLESS', bitrate: 1411, sampleRate: 44100, bitDepth: 16, lossless: true, label: tr('FLAC 16/44.1') }
  if (list.includes('HIGH')) return { mode: 'HIGH', bitrate: 320, lossless: false, label: '320 кбит' }
  return { mode: 'LOW', bitrate: 96, lossless: false, label: '96 кбит' }
}

/**
 * Where a track's sound is. Tidal hands back a manifest rather than a URL; for a plain track that
 * manifest is a direct file, and for a hi-res one it is an MPEG-DASH description whose pieces are
 * what actually play, so both are handled here and the lossless one is preferred.
 */
export async function stream(t: Track): Promise<Stream> {
  const id = t.ti?.id
  if (!id) throw new Error(tr('У трека нет идентификатора Tidal'))
  const want = ['HI_RES_LOSSLESS', 'LOSSLESS', 'HIGH', 'LOW']
  let last: unknown = null
  for (const mode of want) {
    try {
      const m = await api<{ manifests?: { audioMode?: string; mimeType?: string; urls?: string[] }; [k: string]: any }>(
        `/tracks/${id}/playbackinfopostpaywall/v2?audioMode=${mode}&manifestMimeTypes=${encodeURIComponent('audio/flac,audio/mpeg')}`,
      )
      last = m
      const manifest = m.manifests ?? (m as any)
      const url = manifest.urls?.[0]
      if (!url) continue
      // What the answer says it sent, not what the catalog promised: the badge is only as honest as
      // the manifest that came back for this quality.
      const sent = bestQuality([manifest.audioMode].filter((x): x is string => !!x), manifest)
      // A FLAC or MP3 manifest names the file itself: it plays as it is.
      if (!/dash|mpd/i.test(manifest.mimeType ?? '') && !/\.mpd|[?&]format=MPD/i.test(url)) return { url, hls: false, live: false, quality: sent }
      // A DASH manifest is a description, not sound: hls.js cannot read an MPD and neither can an
      // <audio>, so the file it describes has to be taken out of it. Tidal's lossless is one
      // segment for the whole track, which makes that file playable as any other; a track split
      // into pieces is not, and is passed over for a quality that is.
      const file = await dashFile(url)
      if (file) return { url: file, hls: false, live: false, quality: sent }
    } catch (e) {
      last = e
    }
  }
  throw last instanceof Error ? last : new Error(tr('Tidal не отдал звук'))
}

/**
 * The one file a DASH manifest describes, or nothing when it describes several.
 *
 * Tidal's lossless is a single segment holding the whole FLAC, so the manifest's template names one
 * address and that address is the track. A manifest with more than one segment would need a real
 * DASH player, which this app has no reason to carry: the caller takes a lower quality instead.
 */
export async function dashFile(mpdUrl: string): Promise<string | null> {
  let mpd: string
  try {
    mpd = await (await request(mpdUrl, { headers: { accept: 'application/dash+xml' } })).text()
  } catch {
    return null
  }
  return dashFileFrom(mpd, mpdUrl)
}

/** The same, from the manifest's text — what the test can exercise without a network. */
export function dashFileFrom(mpd: string, at: string): string | null {
  // Only the audio matters: a video AdaptationSet would be a different kind of stream entirely.
  const sets = mpd.match(/<AdaptationSet[\s\S]*?<\/AdaptationSet>/g) ?? []
  const audio = sets.find((s) => /audio/i.test(s)) ?? sets[0]
  if (!audio) return null
  const template = audio.match(/<SegmentTemplate\b[^>]*>/)?.[0]
  if (!template) return null
  const attr = (name: string) => template.match(new RegExp(`[ \\t]${name}="([^"]*)"`))?.[1]
  const media = attr('media')
  if (!media) return null

  // How many pieces the sound is in. One piece is the whole track and plays as a file; more than
  // one needs a DASH player, which is what this refuses to be.
  const timeline = audio.match(/<SegmentTimeline\b[\s\S]*?(?:<\/SegmentTimeline>|\/>)/)?.[0]
  let pieces: number
  let time = '0'
  if (timeline) {
    const spans = [...timeline.matchAll(/<S\b([^>]*)>/g)].map((m) => ({
      t: m[1].match(/\bt="(\d+)"/)?.[1],
      r: Number(m[1].match(/\br="(-?\d+)"/)?.[1] ?? '0'),
    }))
    pieces = spans.reduce((n, s) => n + (s.r > 0 ? s.r + 1 : 1), 0)
    time = spans[0]?.t ?? '0'
  } else {
    const duration = Number(attr('duration'))
    const timescale = Number(attr('timescale') || '1')
    const total = secondsOf(mpd.match(/mediaPresentationDuration="([^"]+)"/)?.[1]) || secondsOf(mpd.match(/<Period\b[^>]*\bduration="([^"]+)"/)?.[1])
    if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(timescale) || timescale <= 0) return null
    pieces = total > 0 ? Math.max(1, Math.ceil(total / (duration / timescale))) : 1
  }
  if (pieces !== 1) return null

  const base = audio.match(/<BaseURL>([^<]+)<\/BaseURL>/)?.[1] ?? mpd.match(/<BaseURL>([^<]+)<\/BaseURL>/)?.[1] ?? ''
  const filled = media
    .replace(/\$Number\$/g, '1')
    .replace(/\$Time\$/g, time)
    .replace(/\$RepresentationID\$/g, audio.match(/Representation\b[^>]*\bid="([^"]*)"/)?.[1] ?? '')
    .replace(/\$\w+%0\d+d\$/g, '1')
    .replace(/\$\w+\$/g, '')
  if (/\$/.test(filled)) return null
  try {
    return new URL(filled, base || at).toString()
  } catch {
    return null
  }
}

/** "PT1M2.5S" as seconds, or 0 when it is not a length this can read. */
function secondsOf(iso: string | undefined): number {
  const m = iso?.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?$/)
  if (!m) return 0
  return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)
}

export const streamFailed = (_t: Track) => false

// ------------------------------------------------------------------------------------------- mapping

type Item = Record<string, any>

const artistsOf = (item: Item): ArtistRef[] =>
  (item.artists ?? []).map((a: Item) => ({ id: `ti:a:${a.id}`, name: a.name })).slice(0, 3)

function putTrack(item: Item, cat: CatalogContext): string {
  const id = `ti:t:${item.id}`
  const modes: string[] | undefined = item.mediaMetadata?.streamPreferences?.playbackModeList ?? (item.streamScores ? Object.keys(item.streamScores).map((k: string) => k.toUpperCase()) : undefined)
  const quality = bestQuality(modes)
  return cat.putTrack({
    id,
    service: 'ti',
    title: item.title ?? tr('Без названия'),
    artists: artistsOf(item),
    duration: item.duration ?? 0,
    cover: item.audioQuality === 'HI_RES_LOSSLESS' || quality.lossless ? image(item, 640) : image(item, 320),
    color: colorFor(id),
    album: item.album ? { id: `ti:al:${item.album.id}`, title: item.album.title } : undefined,
    explicit: item.explicit,
    link: `https://tidal.com/track/${item.id}`,
    playable: item.coverType !== undefined,
    ti: { id: String(item.id), lossless: quality.lossless, label: quality.label },
  })
}

/** Tidal's artwork addresses are built from the cover's own name, at a size of our choosing. */
function image(item: Item, size: number): string | null {
  const c = item.cover ?? item.thumbnail
  if (!c || typeof c !== 'string') return null
  return `https://image.tidal.com/covers/${c.replace(/-/g, '/')}/512x512?width=${size}&height=${size}`
}

const SET_KINDS: Record<string, [string, SetKind]> = {
  albums: ['ti:al:', 'album'],
  playlists: ['ti:pl:', 'playlist'],
  'mixed-playlists': ['ti:mix:', 'mix'],
}

function putSet(item: Item, cat: CatalogContext): string | null {
  const kind = Object.entries(SET_KINDS).find(([path]) => (item.__path ?? '').includes(path))
  if (!kind) return null
  const id = kind[1][0] + item.id
  cat.putSet({
    id,
    kind: kind[1][1],
    service: 'ti',
    title: item.title ?? tr('Без названия'),
    subtitle: item.subTitle ?? item.artist?.name ?? 'Tidal',
    cover: image(item, 320),
    color: colorFor(id),
    tracks: [],
    total: item.numberOfTracks,
    link: `https://tidal.com/${kind[0].replace(/s$/, '')}/${item.id}`,
  })
  return id
}

// ------------------------------------------------------------------------------------------ the pages

export async function home(cat: CatalogContext = defaultCatalog): Promise<Section[]> {
  if (!accounts.ti) return []
  const out: Section[] = []
  const feeds = await api<{ pages?: Record<string, { title?: string; rows?: { title?: string; items?: Item[] }[] }> }>('/pages/home').catch(() => ({ pages: {} as Record<string, { title?: string; rows?: { title?: string; items?: Item[] }[] }> }))
  for (const page of Object.values(feeds.pages ?? {})) {
    for (const block of page.rows ?? []) {
      const sets = (block.items ?? []).map((i: Item) => ({ ...i, __path: 'playlists' })).map((i: Item) => putSet(i, cat)).filter(Boolean) as string[]
      if (sets.length) out.push({ title: block.title ?? page.title ?? tr('Для тебя'), sets })
    }
  }
  return out
}

export async function loadSet(id: string, cat: CatalogContext = defaultCatalog): Promise<TrackSet> {
  const known = cat.sets.get(id) ?? { id, kind: 'playlist' as SetKind, service: 'ti' as const, title: 'Tidal', subtitle: 'Tidal', color: colorFor(id), tracks: [] }
  if (id === LIBRARY_ID) {
    const ids: string[] = []
    for (let offset = 0; offset < LIBRARY_MAX; offset += PAGE) {
      const page = await api<{ items?: Item[]; totalNumber?: number }>(`/users/current/favorites/tracks?limit=${PAGE}&offset=${offset}`)
      const items = page.items ?? []
      ids.push(...items.map((i) => putTrack(i.item ?? i, cat)))
      if (items.length < PAGE) break
    }
    return { ...known, id, title: tr('Любимое'), tracks: ids, total: ids.length, loaded: true }
  }
  const [prefix, path] = id.startsWith('ti:al:') ? ['ti:al:', 'albums'] : id.startsWith('ti:pl:') ? ['ti:pl:', 'playlists'] : id.startsWith('ti:mix:') ? ['ti:mix:', 'mixed-playlists'] : [undefined, undefined]
  if (!prefix || !path) throw new Error(tr('Tidal не знает такой подборки'))
  const raw = id.slice(prefix.length)
  const data = await api<{ items?: Item[] }>(`/${path}/${encodeURIComponent(raw)}/tracks?limit=200`)
  return { ...known, tracks: (data.items ?? []).map((i) => putTrack(i, cat)), loaded: true }
}

export async function loadArtist(id: string, cat: CatalogContext = defaultCatalog): Promise<ArtistPage> {
  const raw = id.slice('ti:a:'.length)
  const top = await api<{ items?: Item[] }>(`/artists/${encodeURIComponent(raw)}/tracks?limit=20`).catch(() => ({ items: [] }))
  const releases = await api<{ items?: Item[] }>(`/artists/${encodeURIComponent(raw)}/albums?limit=50`).catch(() => ({ items: [] }))
  const similar = await api<{ items?: Item[] }>(`/artists/${encodeURIComponent(raw)}/similar?limit=20`).catch(() => ({ items: [] }))
  for (const i of releases.items ?? []) cat.putSet({ id: `ti:al:${i.id}`, kind: 'album', service: 'ti', title: i.title, subtitle: 'Tidal', cover: image(i, 320), color: colorFor(`ti:al:${i.id}`), tracks: [] })
  return {
    artist: id,
    top: (top.items ?? []).map((i) => putTrack(i, cat)),
    releases: (releases.items ?? []).map((i) => `ti:al:${i.id}`),
    playlists: [],
    similar: (similar.items ?? []).map((i) => {
      cat.putArtist({ id: `ti:a:${i.id}`, name: i.name, service: 'ti', color: colorFor(`ti:a:${i.id}`), image: image(i, 320) })
      return `ti:a:${i.id}`
    }),
  }
}

export async function search(q: string, cat: CatalogContext = defaultCatalog): Promise<SearchResult> {
  const r = await api<{ tracks?: { items?: Item[] }; albums?: { items?: Item[] }; artists?: { items?: Item[] }; playlists?: { items?: Item[] } }>(
    `/search?query=${encodeURIComponent(q)}&scope=all&limit=${SEARCH_LIMIT}`
  )
  for (const i of r.artists?.items ?? []) cat.putArtist({ id: `ti:a:${i.id}`, name: i.name, service: 'ti', color: colorFor(`ti:a:${i.id}`), image: image(i, 320) })
  for (const i of r.albums?.items ?? []) cat.putSet({ id: `ti:al:${i.id}`, kind: 'album', service: 'ti', title: i.title, subtitle: i.artist?.name ?? 'Tidal', cover: image(i, 320), color: colorFor(`ti:al:${i.id}`), tracks: [] })
  for (const i of r.playlists?.items ?? []) cat.putSet({ id: `ti:pl:${i.id}`, kind: 'playlist', service: 'ti', title: i.title, subtitle: i.creator?.name ?? 'Tidal', cover: image(i, 320), color: colorFor(`ti:pl:${i.id}`), tracks: [] })
  return {
    tracks: (r.tracks?.items ?? []).map((i) => putTrack(i, cat)),
    albums: (r.albums?.items ?? []).map((i) => `ti:al:${i.id}`),
    artists: (r.artists?.items ?? []).map((i) => `ti:a:${i.id}`),
    playlists: (r.playlists?.items ?? []).map((i) => `ti:pl:${i.id}`),
  }
}

export async function library(cat: CatalogContext = defaultCatalog, _opts: LibraryOptions = {}) {
  const liked = await loadSet(LIBRARY_ID, cat)
  const playlists = await api<{ items?: Item[] }>('/users/current/playlists/all-playlists?limit=50').catch(() => ({ items: [] }))
  return {
    liked: liked.id,
    likedIds: liked.tracks,
    playlists: (playlists.items ?? []).map((i) => putSet({ ...i, __path: 'playlists' }, cat)).filter(Boolean) as string[],
    artists: [] as string[],
  }
}

export async function libraryPage(cat: CatalogContext): Promise<LibraryPage> {
  const l = await library(cat)
  return { songs: l.liked, collections: l.playlists, artists: [] }
}

export async function setLiked(t: Track, liked: boolean): Promise<void> {
  if (!t.ti) return
  await api(`/users/current/favorites/tracks/${t.ti.id}`, { method: liked ? 'PUT' : 'DELETE' })
}

export async function resolve(link: string): Promise<{ kind: 'track' | 'set' | 'artist'; id: string } | null> {
  const m = link.match(/tidal\.com\/(?:intl\/)?(track|album|playlist|artist)\/(\d+)/)
  if (!m) return null
  const [, kind, id] = m
  if (kind === 'track') return { kind: 'track', id: `ti:t:${id}` }
  if (kind === 'album') return { kind: 'set', id: `ti:al:${id}` }
  if (kind === 'playlist') return { kind: 'set', id: `ti:pl:${id}` }
  return { kind: 'artist', id: `ti:a:${id}` }
}

export async function related(t: Track): Promise<string[]> {
  if (!t.ti) return []
  const r = await api<{ items?: Item[] }>(`/tracks/${t.ti.id}/similar?limit=20`).catch(() => ({ items: [] }))
  return (r.items ?? []).map((i) => `ti:t:${i.id}`)
}

export async function account(): Promise<{ name: string }> {
  const r = await api<{ userId?: string; nick?: string }>(`${OLD_API}/users/login`, { method: 'POST' }).catch(() => ({}) as { userId?: string })
  return { name: (r as any).nick ?? (r as any).userId ?? 'Tidal' }
}
