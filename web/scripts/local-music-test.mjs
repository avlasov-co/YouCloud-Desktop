import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

// The listener's own files (web/src/lib/services/local.ts): the app's index turned into the catalog
// — every file, albums in disc/track order, artists — searched without case or accents, played from
// the app's loopback by id.
const transpile = (p) =>
  ts.transpileModule(readFileSync(new URL(p, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const deep = () => new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? undefined : deep()), apply: () => deep() })
const stub = (named = {}) => new Proxy(named, { get: (t, k) => (k in t ? t[k] : deep()) })
function load(p, modules = {}, globals = {}) {
  const exports = {}
  vm.runInNewContext(transpile(p), { exports, require: (id) => modules[id] ?? stub(), $state: (x) => x, URL, Map, Set, Date, Math, JSON, Promise, Error, Object, Array, String, Number, RegExp, console, ...globals })
  return exports
}
const i18n = { tr: (s, ...a) => a.reduce((t, x) => t.replace('%s', x), s), i18n: { lang: 'ru' }, pluralWord: () => '' }
const catalog = load('../src/lib/catalog.ts', { './i18n.svelte': i18n })
const BASE = 'http://127.0.0.1:5555/tok'
const q = { codec: '', lossless: false, bits: null, rate: null, channels: null }
const raw = [
  { id: 'lo:t:0000000000000002', title: 'Two', artists: ['Band'], album: 'LP', albumArtist: null, trackNo: 2, discNo: 1, year: 2020, duration: 200, added: 10, art: true, ...q },
  { id: 'lo:t:0000000000000001', title: 'One', artists: ['Band'], album: 'LP', albumArtist: null, trackNo: 1, discNo: 1, year: 2020, duration: 180, added: 30, art: false, codec: 'flac', lossless: true, bits: 24, rate: 96000, channels: 2 },
  { id: 'lo:t:0000000000000003', title: 'Ёлка', artists: ['Группа', 'Гость'], album: 'Зима', albumArtist: 'Группа', trackNo: null, discNo: null, year: null, duration: 0, added: 20, art: false, codec: 'mp3', lossless: false, bits: 16, rate: 44100, channels: 2 },
]
let calls = 0
const extension = { proxyBase: () => BASE, localSupported: () => true, extensionCall: async (name) => (calls++, assert.equal(name, 'lo-library'), { tracks: raw }) }
const local = load('../src/lib/services/local.ts', { '../i18n.svelte': i18n, '../catalog': catalog, '../extension': extension })

assert.equal(catalog.serviceOf('lo:t:1'), 'lo')
assert.equal(catalog.likeable('lo'), false, 'own files have no like')
assert.equal(catalog.ALL_SERVICES.some((s) => s.id === 'lo'), true)
assert.equal(JSON.stringify(catalog.SERVICES.map((s) => s.id)), '["sc","ya","yt","sp"]', 'the browser lists stay')

const lib = await local.library()
assert.equal(lib.liked, 'lo:all')
assert.deepEqual([...lib.likedIds], ['lo:t:0000000000000001', 'lo:t:0000000000000002', 'lo:t:0000000000000003'], 'by artist, album, disc, track')
assert.equal(lib.playlists.length, 2, 'two albums')
const lp = catalog.set(lib.playlists.find((id) => catalog.set(id).title === 'LP'))
assert.deepEqual([...lp.tracks], ['lo:t:0000000000000001', 'lo:t:0000000000000002'], 'album in track order')
assert.equal(lp.subtitle, 'Band')
assert.equal(lp.year, 2020)
assert.equal(lp.cover, `${BASE}/lo-art/lo:t:0000000000000002`, 'the album takes a cover one of its tracks has')

const one = catalog.track('lo:t:0000000000000001')
assert.equal(one.service, 'lo')
assert.equal(one.cover, null)
assert.equal(one.album.id, lp.id)
// No document here, so nothing is ruled out: the file is asked for as it is.
assert.deepEqual({ ...(await local.stream(one)) }, { url: `${BASE}/lo/lo:t:0000000000000001`, hls: false })
assert.equal(one.lo.lossless, true, 'the badge reads the header, not the extension')
assert.equal(one.lo.bits, 24)
assert.deepEqual(catalog.track('lo:t:0000000000000003').artists.map((a) => a.name), ['Группа', 'Гость'])

const s = await local.search('елка')
assert.deepEqual([...s.tracks], ['lo:t:0000000000000003'], 'ё and е alike, any case')
assert.deepEqual([...(await local.search('band')).albums], [lp.id])
assert.deepEqual([...(await local.search('гость')).artists], ['lo:a:Гость'])

const artist = await local.loadArtist('lo:a:Band')
assert.deepEqual([...artist.top], ['lo:t:0000000000000001', 'lo:t:0000000000000002'])
assert.deepEqual([...artist.releases], [lp.id])

const home = await local.home()
assert.equal(home[0].tracks[0], 'lo:t:0000000000000001', 'recently added first')
assert.equal(home[1].sets.length, 2)

const before = calls
await local.library()
assert.equal(calls, before, 'the index is asked once until it changes')
local.invalidate()
await local.library()
assert.equal(calls, before + 1, 'and again after a change')
// The page cache keeps opened albums for days in localStorage: never the listener's own files,
// whose covers live on the app's loopback (a new address every launch) and whose folders change.
const touched = []
const pageCache = new Proxy({}, { get: (_t, k) => (...args) => (touched.push(String(k)), k === 'getCachedSet' || k === 'getCachedArtist' ? { set: catalog.set(lp.id), stale: false, artist: {} } : undefined) })
const live = load('../src/lib/live.ts', { './i18n.svelte': i18n, './catalog': catalog, './pageCache': pageCache, './services/local': local, './accounts.svelte': { accounts: {} } })
await live.loadSet(lp.id)
await live.loadArtist('lo:a:Band').catch(() => {})
assert.deepEqual(touched.filter((k) => /Cached/.test(k)), [], 'local sets and artists bypass the page cache')
// A webview with no FLAC or ALAC decoder (the usual Windows and Linux webview): a lossless file is
// asked for as the PCM the app decoded, so it plays instead of failing. An unknown codec is left
// alone, and a codec the webview has is never needlessly decoded.
const noFlac = load(
  '../src/lib/services/local.ts',
  { '../i18n.svelte': i18n, '../catalog': catalog, '../extension': extension },
  { document: { createElement: () => ({ canPlayType: (t) => (t === 'audio/mpeg' || t === 'audio/wav' ? 'probably' : '') }) } },
)
assert.equal(noFlac.playable('flac'), false)
assert.equal(noFlac.playable('alac'), false)
assert.equal(noFlac.playable('mp3'), true, 'a codec the webview has is played as it is')
assert.equal(noFlac.playable(''), true, 'an unknown codec is not guessed at')
// ALAC is asked about the way canPlayType understands it (in MP4, not `audio/alac`), so a webview
// that really has an ALAC decoder — macOS — is never made to take the decoded copy.
const asked = []
const macish = load(
  '../src/lib/services/local.ts',
  { '../i18n.svelte': i18n, '../catalog': catalog, '../extension': extension },
  { document: { createElement: () => ({ canPlayType: (t) => (asked.push(t), t.includes('alac') || t === 'audio/flac' ? 'probably' : '') }) } },
)
assert.equal(macish.playable('alac'), true, 'ALAC in MP4 is what a Mac webview answers about')
assert.ok(asked.includes('audio/mp4; codecs="alac"'), `asked: ${asked.join(', ')}`)
assert.equal(macish.playable('mp3'), false)
// The route itself: a track the webview cannot decode is asked for as the app's decoded PCM.
assert.deepEqual({ ...(await noFlac.stream({ id: 'lo:t:1', service: 'lo', title: 'x', artists: [], duration: 1, lo: { id: 'lo:t:1', playable: false } })) }, { url: `${BASE}/lo-dec/lo:t:1`, hls: false })
assert.deepEqual({ ...(await noFlac.stream({ id: 'lo:t:2', service: 'lo', title: 'y', artists: [], duration: 1, lo: { id: 'lo:t:2', playable: true } })) }, { url: `${BASE}/lo/lo:t:2`, hls: false })
const lossy = catalog.track('lo:t:0000000000000003')
assert.equal(lossy.lo.playable, true, 'the index made without a document never forces a decode')
// The badge a row shows: read from the header, so a 24-bit/96 kHz file says Hi-Res and a CD rip
// says Lossless, while a lossy file says nothing at all.
const quality = load('../src/lib/quality.ts', { './i18n.svelte': i18n })
assert.equal(quality.qualityBadge({ lossless: true, bits: 24, rate: 96000 }), 'Hi-Res')
assert.equal(quality.qualityBadge({ lossless: true, bits: 16, rate: 44100 }), 'Lossless')
assert.equal(quality.qualityBadge({ lossless: true, bits: 16, rate: 48000 }), 'Lossless', '48 kHz is still CD')
assert.equal(quality.qualityBadge({ lossless: true, bits: 16, rate: 88200 }), 'Hi-Res', 'the rate alone makes it hi-res')
assert.equal(quality.qualityBadge({ lossless: false, bits: 320, rate: 44100 }), '', 'a lossy file gets no badge')
assert.equal(quality.qualityBadge(undefined), '', 'a track with no file gets no badge')
assert.equal(quality.qualityDetail({ lossless: true, bits: 24, rate: 96000 }), '24 бит · 96 кГц')
assert.equal(quality.qualityDetail({ lossless: false }), '')
console.log('Local music: catalog, albums, artists, search, stream, home, cache, no page cache, codec routing, quality badge passed')
