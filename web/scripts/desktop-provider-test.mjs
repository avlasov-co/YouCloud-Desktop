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
const imports = {
  './extension': { desktopHost: () => desktop },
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

const live = load('../src/lib/live.ts')

const id = '2JRo0gjbX4GrCqBYdRohoo'
const spotify = { id: `sp:t:${id}`, service: 'sp', sp: { id, uri: `spotify:track:${id}` } }
const apple = { id: 'am:t:123', service: 'am', am: { id: '123', catalog: true } }

const direct = await live.stream(spotify)
assert.equal(direct.provider, 'spotify', 'desktop Spotify uses the provider engine')
assert.equal(direct.uri, `spotify:track:${id}`)
assert.equal(direct.url, undefined)
assert.equal(live.streamFailed(spotify), false, 'a Spotify engine error cannot retry through the matcher')
await assert.rejects(live.stream(apple), /Apple Music/)
assert.equal(live.streamFailed(apple), false, 'an unavailable desktop Apple track cannot retry through the matcher')
assert.equal(matches, 0, 'desktop provider playback never asks other services for audio')

desktop = false
assert.equal((await live.stream(spotify)).url, 'https://example.test/matched.mp3', 'the browser retains the existing audio path')
assert.equal(matches, 1)

console.log('Desktop provider routing: exact track, explicit Apple Music error, no cross-provider fallback')

desktop = true
const stash = new Map([['yc.desktop.soloist.port', '9090']])
const calls = []
const timers = new Map()
let timerId = 0
let snapshot = { is_active: true, status: 'idle' }
let htmlPlayed = false
let spotifyStatusAtHtmlPlay
const globals = {
  localStorage: { getItem: (key) => stash.get(key) ?? null, setItem: (key, value) => stash.set(key, value), removeItem: (key) => stash.delete(key) },
  location: { hash: '' },
  navigator: {},
  addEventListener() {},
  $state: (value) => value,
  $effect: { root() {} },
  setTimeout: (callback, ms) => (timers.set(++timerId, { callback, ms }), timerId),
  clearTimeout: (id) => timers.delete(id),
  DOMException,
  Audio: class extends EventTarget {
    pause() {}
    removeAttribute() {}
    load() {}
    async play() {
      htmlPlayed = true
      spotifyStatusAtHtmlPlay = snapshot.status
    }
  },
}
const flush = () => new Promise((resolve) => setImmediate(resolve))
async function advance(ms) {
  const tick = [...timers.entries()].find(([, timer]) => timer.ms === ms)
  assert.ok(tick, `A ${ms} ms Spotify timer was scheduled`)
  timers.delete(tick[0])
  tick[1].callback()
  await flush()
}

imports['./extension'].extensionCall = async (name, _timeout, command) => {
  calls.push(command)
  assert.equal(name, 'soloist')
  if (command.op === 'connect' || command.op === 'setup') return '45321'
  if (command.op === 'state') return snapshot
  if (command.op === 'pause') snapshot = { ...snapshot, status: 'paused' }
  return true
}
imports['./live'] = live
imports['./spotifySoloist'] = load('../src/lib/spotifySoloist.ts', globals)
const soloist = imports['./spotifySoloist']
assert.equal(await soloist.playbackPort(), '9090', 'a previously saved manual output remains usable')
soloist.forgetSoloistOutput()
const callsBeforeUnconfiguredPlay = calls.length
await assert.rejects(() => soloist.playbackPort(), /Spotify.*не настроен/)
assert.equal(calls.length, callsBeforeUnconfiguredPlay, 'playback without a configured output makes no native call')
await soloist.setupSoloist('fixture-key')
assert.ok(calls.some(({ op, key }) => op === 'setup' && key === 'fixture-key'))
assert.ok(![...stash.values()].includes('fixture-key'), 'YouCloud does not persist the API key')
assert.equal(await soloist.playbackPort(), '45321', 'explicit setup enables the managed output')
assert.equal(stash.has('yc.desktop.soloist.port'), false, 'dynamic engine ports are discovered again after restarting')
await soloist.connectSoloist('')
assert.equal(await soloist.playbackPort(), '45321', 'explicit connection can reuse an existing managed setup')
soloist.forgetSoloistOutput()
await assert.rejects(() => soloist.playbackPort(), /Spotify.*не настроен/, 'disconnect also disables managed output')
await soloist.connectSoloist('9090')
const anchored = { status: 'playing', position: { position_ms: 500, timestamp_ms: 10_000, speed: 1 } }
assert.equal(imports['./spotifySoloist'].soloistPosition(anchored, 10, 11_000), 1.5)
assert.equal(imports['./spotifySoloist'].soloistPosition({ ...anchored, status: 'paused' }, 10, 11_000), 0.5)
imports['./radioHistory'] = { radioHistory: () => [] }
imports['./media.svelte'] = { reach: (url) => url, readable: () => true }
imports['./toast.svelte'] = { reason: String, toast: (message) => assert.fail(message) }
const state = load('../src/lib/state.svelte.ts', globals)
const localTrack = { id: 'lo:t:one', service: 'lo', lo: { id: 'one' }, duration: 10 }
catalog.set(spotify.id, spotify)
catalog.set(localTrack.id, localTrack)

soloist.forgetSoloistOutput()
const unconfiguredToasts = []
imports['./toast.svelte'] = { reason: String, toast: (message) => unconfiguredToasts.push(message) }
const unconfiguredPlayer = load('../src/lib/state.svelte.ts', globals)
const beforeUnconfiguredPlay = calls.length
unconfiguredPlayer.playQueue([spotify.id])
await flush()
assert.equal(calls.length, beforeUnconfiguredPlay, 'pressing Play with no Spotify output leaves the native bridge idle')
assert.equal(unconfiguredPlayer.player.playing, false)
assert.equal(unconfiguredPlayer.player.loading, false)
assert.equal(unconfiguredToasts.length, 1)
await soloist.connectSoloist('9090')

state.playQueue([spotify.id, localTrack.id])
await flush()
assert.ok(calls.some((call) => call.op === 'play' && call.uri === spotify.sp.uri))
assert.equal(state.player.playing, false, 'the dispatch acknowledgement is not proof of playback')

snapshot = { is_active: true, status: 'playing', item: { entity_type: 'ad' } }
await advance(850)
assert.equal(state.player.providerAd, true)
const count = calls.length
state.next()
state.seek(10)
await flush()
assert.equal(calls.length, count, 'the player leaves the provider in control of an ad')

snapshot = { is_active: true, status: 'playing', item: { entity_type: 'track', uri: spotify.sp.uri }, position: { position_ms: 2500 } }
await advance(850)
assert.equal(state.player.providerAd, false)
assert.equal(state.player.playing, true)
assert.equal(state.player.position, 2.5)
state.jump(1)
await flush()
await advance(200)
assert.equal(htmlPlayed, true, 'the existing local player takes over after pausing Spotify')
assert.equal(spotifyStatusAtHtmlPlay, 'paused')
assert.equal(state.currentTrack().id, localTrack.id)
assert.equal(matches, 1, 'desktop transport never reached the old matcher')

htmlPlayed = false
snapshot = { is_active: true, status: 'idle' }
state.playQueue([spotify.id, localTrack.id])
await flush()
state.jump(1)
await flush()
assert.equal(htmlPlayed, false, 'an idle snapshot cannot cancel an acknowledged but pending Spotify start')
snapshot = { is_active: true, status: 'playing', item: { entity_type: 'track', uri: spotify.sp.uri } }
await advance(200)
await advance(200)
assert.equal(htmlPlayed, true)
assert.equal(spotifyStatusAtHtmlPlay, 'paused', 'a delayed Spotify start is paused before local playback')

const song = { is_active: true, status: 'playing', item: { entity_type: 'track', uri: spotify.sp.uri, decorations: { playback: { duration_ms: 10_000 } } }, position: { position_ms: 9_750 }, available_actions: { skip_next: {} } }
snapshot = song
state.playQueue([spotify.id, localTrack.id])
await flush()
state.next()
await flush()
assert.equal(state.currentTrack().id, localTrack.id, 'Next follows the displayed YouCloud queue')
await advance(200)

snapshot = song
state.playQueue([spotify.id, localTrack.id])
await flush()
snapshot = { is_active: true, status: 'idle' }
await advance(850)
assert.equal(state.currentTrack().id, localTrack.id, 'natural Spotify completion advances the YouCloud queue')

snapshot = song
state.playQueue([spotify.id, localTrack.id])
await flush()
const reopened = load('../src/lib/state.svelte.ts', globals)
htmlPlayed = false
reopened.jump(1)
await flush()
assert.equal(htmlPlayed, false, 'reopening restores Spotify ownership before selecting local audio')
await advance(200)
assert.equal(htmlPlayed, true)
assert.equal(spotifyStatusAtHtmlPlay, 'paused')
console.log('Desktop provider player: Spotify confirmation, ad handling and local playback handoff passed')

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
