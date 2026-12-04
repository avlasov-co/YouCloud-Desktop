import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

// Pins how a Spotify track finds its sound (YouTube Music, SoundCloud, Yandex): for each case the
// order candidates are tried in when every source fails, and the one chosen when they all work.
// Recorded from the code before the matcher moved to services/audioMatch.ts; it must not move.
// GOLDEN_WRITE=1 rewrites the recording (only ever from code known to be right).
const here = (p) => new URL(p, import.meta.url)
const GOLDEN = here('./fixtures/audio-match-golden.json')

const transpile = (path) =>
  ts.transpileModule(readFileSync(here(path), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText

/** Anything not named: a function that does nothing, so unrelated imports load. */
const stub = (named = {}) => new Proxy(named, { get: (t, k) => (k in t ? t[k] : () => undefined) })

function load(path, modules, extra = {}) {
  const exports = {}
  const storage = new Map()
  vm.runInNewContext(transpile(path), {
    exports,
    require: (id) => {
      if (id in modules) return modules[id]
      throw new Error(`${path}: unexpected import ${id}`)
    },
    localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k) },
    URL, URLSearchParams, setTimeout, clearTimeout, Promise, Error, JSON, Map, Set, Math, Date, Number, String, Array, Object, RegExp, encodeURIComponent, decodeURIComponent, AbortSignal, TextEncoder, TextDecoder, console,
    ...extra,
  })
  return { exports, storage }
}

const match = load('../src/lib/services/spotifyMatch.ts', {}).exports

/** The modules a matcher sees, for one case; [log] gets every stream attempt; [ok] decides success. */
function sources(c, log, ok) {
  const yaTracks = new Map(Object.entries(c.search.yaTracks ?? {}))
  const attempt = (key) => {
    log.push(key)
    if (!ok) throw new Error(`fail ${key}`)
    return { url: `https://audio.test/${key}`, hls: false }
  }
  return {
    '../i18n.svelte': { tr: (s, ...a) => a.reduce((t, x) => t.replace('%s', x), s), i18n: { lang: 'ru' } },
    '../accounts.svelte': { accounts: { yt: c.connected.yt, sc: c.connected.sc ? { token: 't' } : null, ya: c.connected.ya ? { token: 't' } : null, sp: { token: 't' } }, setSpotify() {}, spClientToken: () => '', spToken: () => '' },
    '../catalog': stub({ tracks: yaTracks, artists: new Map(), sets: new Map(), defaultCatalog: {} }),
    '../extension': stub({ spotifySupported: () => true }),
    '../net': stub({ HttpError: class extends Error {} }),
    '../toast.svelte': stub(),
    '../spotifyNative': stub({ enabled: () => false, tried: () => false }),
    './spotifyMatch': match,
    './audioMatch': undefined,
    './youtube': stub({
      signedIn: async () => c.connected.yt,
      searchSongs: async () => c.search.ytSongs ?? [],
      searchVideos: async () => c.search.ytVideos ?? [],
      searchWebVideos: async () => c.search.ytWeb ?? [],
      stream: async (t) => attempt(`yt:${t.yt.videoId}`),
      streamFailed: () => false,
    }),
    './soundcloud': stub({ searchTracks: async () => c.search.sc ?? [], stream: async (t) => attempt(`sc:${t.id.slice('sc:t:'.length)}`) }),
    './yandex': stub({ search: async () => (c.search.yaIds ? { tracks: c.search.yaIds } : null), stream: async (t) => attempt(t.id).url }),
  }
}

/** spotify.stream(track) for case [c]: every source failing or every source working. */
async function run(c, ok) {
  const log = []
  const modules = sources(c, log, ok)
  // The matcher may live in spotify.ts (before) or in audioMatch.ts (after); both load the same way.
  try {
    modules['./audioMatch'] = load('../src/lib/services/audioMatch.ts', modules).exports
  } catch (e) {
    if (!String(e.message).includes('ENOENT')) throw e
    delete modules['./audioMatch']
  }
  const { exports: spotify, storage } = load('../src/lib/services/spotify.ts', modules)
  if (c.priority === 'sc') storage.set('yc.spotifyAudioPriority', 'sc')
  try {
    await spotify.stream(c.track)
    return { attempts: log, error: null }
  } catch (e) {
    return { attempts: log, error: e.message }
  }
}

const cases = JSON.parse(readFileSync(here('./fixtures/audio-match-cases.json'), 'utf8'))
const got = {}
for (const c of cases) {
  const failing = await run(c, false)
  const working = await run(c, true)
  got[c.name] = { order: failing.attempts, lastError: failing.error, chosen: working.attempts[0] ?? null, chosenError: working.error }
}

if (process.env.GOLDEN_WRITE) {
  writeFileSync(GOLDEN, JSON.stringify(got, null, 2) + '\n')
  console.log(`Audio match golden: wrote ${Object.keys(got).length} cases`)
} else {
  const want = JSON.parse(readFileSync(GOLDEN, 'utf8'))
  for (const name of Object.keys(want)) assert.deepEqual(JSON.parse(JSON.stringify(got[name])), want[name], `${name}: Spotify's matching moved`)
  assert.equal(Object.keys(got).length, Object.keys(want).length, 'same cases')
  console.log(`Audio match golden: ${Object.keys(want).length} cases unchanged`)
}

// Apple Music gives a song's ISRC; SoundCloud's publisher metadata sometimes has it too. Between
// candidates the matcher scores alike, the one with the same ISRC goes first. Spotify passes none.
{
  const c = {
    priority: 'sc',
    connected: { yt: false, sc: true, ya: false },
    search: {
      sc: [
        { id: 81, title: 'Song', user: { username: 'artist' }, duration: 180000, streamable: true, policy: 'ALLOW', media: { transcodings: [{ format: { protocol: 'hls' }, snipped: false }] }, publisher_metadata: { artist: 'Artist', isrc: 'GBAAA0000001' } },
        { id: 82, title: 'Song', user: { username: 'artist' }, duration: 180000, streamable: true, policy: 'ALLOW', media: { transcodings: [{ format: { protocol: 'hls' }, snipped: false }] }, publisher_metadata: { artist: 'Artist', isrc: 'USBBB0000002' } },
      ],
    },
  }
  const track = { id: 'am:t:9', service: 'am', title: 'Song', artists: [{ id: 'am:a:9', name: 'Artist' }], duration: 180 }
  const chosen = async (isrc) => {
    const log = []
    const modules = sources(c, log, true)
    const audioMatch = load('../src/lib/services/audioMatch.ts', modules).exports
    await audioMatch.findAudio(track, { noSourcesError: 'none', notFoundError: 'not found', failedError: 'failed', priority: 'sc', isrc, cacheKey: track.id })
    return log[0]
  }
  assert.equal(await chosen(undefined), 'sc:81', 'without an ISRC, the first of equals')
  assert.equal(await chosen('USBBB0000002'), 'sc:82', 'the same ISRC goes first')
  assert.equal(await chosen('usbbb0000002'), 'sc:82', 'ISRCs compare without case')
  console.log('Audio match: ISRC tie-break passed')
}
