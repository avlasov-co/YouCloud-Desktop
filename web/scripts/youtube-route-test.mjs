// How a YouTube track's sound is found: every route asked at once, the first usable answer taken,
// yt-dlp waited for only briefly and then left to finish for next time. No account or network used.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

const tr = (s, ...args) => s.replace(/%s/g, () => String(args.shift()))

/** What the doubles recorded, and what each route is told to do next. */
const seen = { ytdlp: 0, vr: 0, clients: [], post: 0 }
const behaviour = {
  ytdlp: async () => {
    seen.ytdlp++
    await new Promise((done) => setTimeout(done, 50))
    return { url: 'https://example.test/ytdlp.m4a?expire=99999999999', expire: 99999999999000, live: false }
  },
  vr: async () => raw('https://example.test/vr.m4a?expire=99999999999'),
  client: async (name) => {
    seen.clients.push(name)
    throw new Error(`client ${name} refused`)
  },
}
/** yt-dlp's own clock, so a test can make it answer after the grace without waiting for it. */
let ytdlpDelay = 50

/** What YouTube's player endpoint answers for a track whose sound is at [url]. */
const raw = (url) => ({
  playabilityStatus: { status: 'OK', reason: '' },
  videoDetails: { isLive: false },
  streamingData: { adaptiveFormats: [{ mimeType: 'audio/mp4', bitrate: 128, url }] },
})

function load(extra = {}) {
  const source = readFileSync(new URL('../src/lib/services/youtube.ts', import.meta.url), 'utf8').replaceAll('import.meta.env.DEV', 'false')
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  const imports = {
    '../i18n.svelte': { tr, i18n: { lang: 'ru' } },
    '../accounts.svelte': { accounts: { yt: true } },
    '../catalog': {
      artists: new Map(), tracks: new Map(), sets: new Map(), colorFor: () => '#888', compact: String, countWords: () => '',
      defaultCatalog: {}, putArtist: () => '', putSet: () => '', putTrack: () => '',
    },
    '../extension': {
      extension: async () => '0.9.0',
      extensionCall: async (name) => (name === 'yt-account' ? true : null),
      extensionHost: () => 'desktop',
      helper: async () => ({ version: '1.1.0' }),
      hostStreams: async () => true,
      hostStream: async (videoId, live) => {
        seen.ytdlp++
        await new Promise((done) => setTimeout(done, ytdlpDelay))
        return behaviour.ytdlp(videoId, live)
      },
      mediaRelay: () => true,
      ...extra.extension,
    },
    '../net': {
      at: (o, ...path) => path.reduce((v, k) => v?.[k], o),
      getText: async () => '',
      HttpError: class HttpError extends Error {},
      postJson: async (url, body) => {
        seen.post++
        seen.vr++
        return behaviour.vr(body.videoId)
      },
      request: async () => new Response(''),
    },
    '../formats': { orderAudio: (f) => f }, '../lru': { Lru: class extends Map { constructor() { super() } } },
    'youtubei.js/web': {
      Innertube: {
        create: async () => ({
          getBasicInfo: (videoId, opts) => behaviour.client(opts.client, videoId),
          session: { player: { decipher: async (u) => u.replace('n=', 'sig=') } },
        }),
      },
      UniversalCache: class {},
      Platform: { shim: {} },
    },
  }
  vm.runInNewContext(js, {
    exports: module.exports,
    module,
    require: (id) => {
      assert.ok(id in imports, `unexpected dependency ${id}`)
      return imports[id]
    },
    URL, URLSearchParams, Response, Headers, Request, setTimeout, clearTimeout, setInterval, clearInterval,
    Promise, Error, JSON, Math, Date, Number, String, Array, Object, RegExp, Map, Set, Boolean, Symbol, Infinity, NaN,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    document: undefined, navigator: { connection: {} }, console,
  })
  return module.exports
}

const track = () => ({ id: 'yt:t:aaaaaaaaaaa', yt: { videoId: 'aaaaaaaaaaa' }, live: false })
const reset = () => {
  for (const k of Object.keys(seen)) seen[k] = Array.isArray(seen[k]) ? [] : 0
  ytdlpDelay = 50
  behaviour.ytdlp = async () => ({ url: 'https://example.test/ytdlp.m4a?expire=99999999999', expire: 99999999999000, live: false })
  behaviour.vr = async () => {
    // A little slower than yt-dlp at its best, a little quicker than its worst: the race, not the
    // order they were asked in, is what decides.
    await new Promise((done) => setTimeout(done, 5))
    return raw('https://example.test/vr.m4a?expire=99999999999')
  }
  behaviour.client = async (name) => {
    seen.clients.push(name)
    throw new Error(`client ${name} refused`)
  }
}

// yt-dlp is slow and the cheap route answers: the listener is not made to wait for yt-dlp, and both
// were asked, so yt-dlp's link is kept for the next ask rather than thrown away.
{
  reset()
  const yt = load()
  const got = await yt.stream(track())
  assert.match(got.url, /vr\.m4a/, 'the route that answers first plays')
  assert.equal(seen.ytdlp, 1, 'yt-dlp was asked at the same time, not first and alone')
  assert.equal(seen.vr, 1)
  await new Promise((done) => setTimeout(done, 80))
  const again = await yt.stream(track())
  assert.match(again.url, /ytdlp\.m4a/, 'yt-dlp answered late and its link is what the next ask uses')
  assert.equal(seen.vr, 1, 'and nothing was asked a second time')
}

// yt-dlp answers inside the grace: it is the better route, so it is the one taken.
{
  reset()
  ytdlpDelay = 1
  const yt = load()
  const got = await yt.stream(track())
  assert.match(got.url, /ytdlp\.m4a/, 'yt-dlp in time wins over the cheap route')
}

// Twice too slow and yt-dlp is left alone for a while: a queue does not pay for it per track.
{
  reset()
  ytdlpDelay = 50
  const yt = load()
  for (let i = 0; i < 2; i++) {
    const t = track()
    t.yt.videoId = `aaaaaaaaaa${i}`
    t.id = `yt:t:${t.yt.videoId}`
    assert.match((await yt.stream(t)).url, /vr\.m4a/)
    await new Promise((done) => setTimeout(done, 80))
  }
  const before = seen.ytdlp
  const third = track()
  third.yt.videoId = 'aaaaaaaaaabb'
  third.id = 'yt:t:aaaaaaaaaabb'
  assert.match((await yt.stream(third)).url, /vr\.m4a/)
  assert.equal(seen.ytdlp, before, 'a third track does not wait on yt-dlp after it failed twice')
}

// Every route refuses: what the listener hears is the first refusal, the one they can act on.
{
  reset()
  behaviour.ytdlp = async () => {
    throw new Error('Sign in to confirm you’re not a bot')
  }
  behaviour.vr = async () => ({ playabilityStatus: { status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm you’re not a bot' } })
  const yt = load()
  await assert.rejects(yt.stream(track()), /not a bot/, 'the actionable refusal is the one kept')
}

// The cheap pair refusing is not the end of it: the signed-in clients left over are still asked in
// turn, and the one that has the track is taken.
{
  reset()
  behaviour.ytdlp = async () => {
    throw new Error('yt-dlp has no link for it')
  }
  behaviour.vr = async () => ({ playabilityStatus: { status: 'ERROR', reason: 'Video unavailable' } })
  behaviour.client = async (name) => {
    seen.clients.push(name)
    if (name !== 'WEB_EMBEDDED') throw new Error(`${name} has no link for it`)
    const url = 'https://example.test/client.m4a?expire=99999999999'
    return { playability_status: { status: 'OK' }, basic_info: { is_live: false }, streaming_data: { adaptive_formats: [{ has_audio: true, bitrate: 128, url, decipher: async () => url }] } }
  }
  const yt = load()
  const got = await yt.stream(track())
  assert.match(got.url, /client\.m4a/, 'a signed-in client still answers when the cheap routes refuse')
  assert.ok(seen.clients.includes('WEB_EMBEDDED'), 'and the clients are worked through, not given up on')
}

// A broadcast is a broadcast whichever route found it.
{
  reset()
  behaviour.vr = async () => ({ playabilityStatus: { status: 'OK', reason: '' }, videoDetails: { isLive: true }, streamingData: { hlsManifestUrl: 'https://example.test/live.m3u8' } })
  ytdlpDelay = 50
  const yt = load()
  const t = track()
  const got = await yt.stream(t)
  assert.match(got.url, /live\.m3u8/)
  assert.equal(got.live, true, 'a broadcast found as one marks the track live')
  assert.equal(t.live, true)
}

console.log('YouTube routes: first answer wins, yt-dlp grace and cooldown, late link kept, refusal kept, broadcast marked passed')
