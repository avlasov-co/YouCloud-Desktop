import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

let desktop = true
let matches = 0
const matching = {
  stream: async () => {
    matches++
    return { url: 'https://example.test/matched.mp3', hls: false }
  },
  streamFailed: () => true,
}
const local = { stream: async () => ({ url: 'http://127.0.0.1/local.wav', hls: false }) }
const catalog = new Map()
const stash = new Map()
const store = {
  getItem: (key) => stash.get(key) ?? null,
  setItem: (key, value) => stash.set(key, String(value)),
  removeItem: (key) => stash.delete(key),
}
const imports = {
  './extension': { desktopHost: () => desktop, proxyBase: () => 'http://127.0.0.1/x' },
  './i18n.svelte': { tr: (s) => s },
  './catalog': { track: (id) => catalog.get(id), putTrack: (t) => catalog.set(t.id, t) },
  './services/spotify': matching,
  './services/applemusic': matching,
  './services/local': local,
}

function load(path, globals = {}) {
  const exports = {}
  const source = readFileSync(new URL(path, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
  vm.runInNewContext(outputText, { exports, require: (id) => imports[id] ?? {}, ...globals })
  return exports
}

imports['./spotifyNative'] = load('../src/lib/spotifyNative.ts', { localStorage: store })
const live = load('../src/lib/live.ts')

const id = '2JRo0gjbX4GrCqBYdRohoo'
const spotify = { id: `sp:t:${id}`, service: 'sp', sp: { id, uri: `spotify:track:${id}` } }
const apple = { id: 'am:t:123', service: 'am', am: { id: '123', catalog: true } }
const native = imports['./spotifyNative']

// The desktop app makes Spotify's sound itself and serves it from its own loopback; the audio
// matched through the other services is what is tried when it cannot — a free account has no
// stream an app may play at all, and Spotify has no file for every track.
const direct = await live.stream(spotify)
assert.equal(direct.url, 'http://127.0.0.1/x/sp/' + id, 'desktop Spotify plays from the app loopback')
assert.equal(direct.hls, false)
assert.equal(typeof direct.next, 'function', 'the matched audio stays reachable when the app cannot play the track')
assert.equal((await direct.next()).url, 'https://example.test/matched.mp3', 'the fallback is the audio matcher')
assert.equal(matches, 1)
await assert.rejects(live.stream(apple), /Apple Music/, 'Apple Music says so rather than failing silently')

// A track the app already failed on goes straight to the matcher: a queue is not retried one
// failure at a time on every replay.
native.markFailed(id)
assert.equal((await live.stream(spotify)).url, 'https://example.test/matched.mp3', 'an unplayable track does not ask the app again')
native.forget(id)
assert.equal((await live.stream(spotify)).url, 'http://127.0.0.1/x/sp/' + id, 'forgetting lets the app be asked again')

// The listener's own switch: off leaves the matcher as the only route.
native.setEnabled(false)
assert.equal((await live.stream(spotify)).url, 'https://example.test/matched.mp3', 'switching the built-in client off keeps the old route')
native.setEnabled(true)
assert.equal((await live.stream(spotify)).url, 'http://127.0.0.1/x/sp/' + id, 'and switching it back on takes effect at once')

// A free account has no stream this app may play at all, and Spotify says so before any track is
// asked for. Remembering the tier is what keeps the first track of a session from waiting on a
// route that cannot answer; the tier arrives from the app's own answer, cached by status().
native.setTier('free')
assert.equal(native.tier(), 'free')
assert.equal(native.worthTrying('anything'), false, 'a free account is never asked natively')
assert.equal((await live.stream(spotify)).url, 'https://example.test/matched.mp3', 'and the queue goes straight to matched audio')
native.setTier('premium')
assert.equal(native.worthTrying('anything'), true, 'a premium account is asked again')
native.setTier('unknown')
assert.equal(native.worthTrying('anything'), true, '"the app did not say" still tries')
native.setTier('unknown')

// The first failure asks the app what the account is, so the rest of the queue never waits on a
// route that cannot answer. The stub answers with a free account.
let tierAsks = 0
imports['./extension'].extensionCall = async (name) => {
  if (name === 'sp-native') {
    tierAsks++
    return { enabled: true, tier: 'free', signedIn: true }
  }
  throw new Error(name)
}
native.setTier('unknown')
native.noteFailure('a-track-that-failed')
await new Promise((resolve) => setTimeout(resolve, 0))
assert.equal(tierAsks, 1, 'one failure asks the app about the account')
assert.equal(native.tier(), 'free', 'and the answer is remembered')
assert.equal(native.worthTrying('the-next-track'), false, 'so the rest of the queue goes straight to matched audio')
native.noteFailure('another-track')
await new Promise((resolve) => setTimeout(resolve, 0))
assert.equal(tierAsks, 1, 'and it is not asked again')
delete imports['./extension'].extensionCall
native.setTier('unknown')

// One failure the app actually reported: the queue stops asking for that track, and only that one.
native.noteFailure(id)
assert.equal(native.worthTrying(id), false, 'a track the app could not play is not asked for again')
assert.equal(native.worthTrying('some-other-track'), true, 'and the rest of the queue is untouched')
native.forget(id)

desktop = false
assert.equal((await live.stream(spotify)).url, 'https://example.test/matched.mp3', 'the browser keeps the audio path it always had')
console.log('Desktop Spotify routing: loopback stream, matched-audio fallback, failed track, free account, listener switch, browser path passed')


// SoundCloud can retire a rendition or return a preview alongside a full stream.
const releases = []
const scCatalog = new Map()
const scVariant = (name, preset = name, protocol = 'hls', snipped = false) => ({
  url: `https://api-v2.soundcloud.com/media/${name}`,
  preset, format: { protocol }, snipped,
})
const entries = [
  scVariant('aac_160k'),
  scVariant('preview', 'aac_160k', 'hls', true),
  scVariant('aac_96k'),
  scVariant('abr_sq'),
  scVariant('encrypted', 'aac_160k', 'ctr-encrypted-hls'),
]
imports['../i18n.svelte'] = { tr: (s) => s }
imports['../accounts.svelte'] = { scToken: () => undefined }
imports['../catalog'] = { tracks: scCatalog, colorFor: () => '', putTrack: (t) => (scCatalog.set(t.id, t), t.id) }
class SoundCloudHttpError extends Error {
  constructor(status, body) { super(`HTTP ${status}`); Object.assign(this, { status, body }) }
}
imports['../net'] = {
  HttpError: SoundCloudHttpError,
  request: async (target) => {
    const url = new URL(target)
    releases.push(url.pathname)
    const response = (data, status = 200) => new Response(JSON.stringify(data), { status })
    if (url.pathname === '/tracks/7') return response({ id: 7, media: { transcodings: entries } })
    if (url.pathname === '/tracks/8') return response({ id: 8, media: { transcodings: [entries.at(-1)] } })
    if (url.pathname.includes('aac_160k')) return response({}, 410)
    return response({ url: 'https://playback.media-streaming.soundcloud.cloud' + url.pathname + '/playlist.m3u8' })
  },
}
const sc = load('../src/lib/services/soundcloud.ts', { URL, localStorage: { getItem: () => 'fixture' } })
const scStream = await sc.stream({ id: 'sc:t:7' })
assert.match(scStream.url, /aac_96k/)
assert.equal(scStream.hls, true)
assert.equal(scStream.preview, false)
assert.match((await scStream.next()).url, /abr_sq/)
assert.deepEqual(releases, ['/tracks/7', '/media/aac_160k', '/media/aac_96k', '/media/abr_sq'])
assert.equal((await sc.stream({ id: 'sc:t:9', sc: { transcodings: [entries[1]] } })).preview, true)
await assert.rejects(() => sc.stream({ id: 'sc:t:8' }), /SoundCloud/)
assert.ok(!releases.includes('/media/encrypted'))
console.log('SoundCloud playback: refreshed metadata, AAC fallback, subsequent rendition, preview, and entitlement passed')
