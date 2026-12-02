import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

// The site in the desktop app: requests and media go to the app's loopback (proxyBase), YouTube's
// sound included so the wave can read it; WebKit without captureStream hears through Web Audio;
// a webview without Opus gets AAC first.
const BASE = 'http://127.0.0.1:5555/' + 'ab'.repeat(32)
let base = ''

function load(path, modules, globals = {}) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8')
  const out = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const exports = {}
  vm.runInNewContext(out, {
    exports,
    require: (id) => {
      if (id in modules) return modules[id]
      throw new Error(`${path}: unexpected import ${id}`)
    },
    URL, AbortSignal, setTimeout, Promise, Error, JSON,
    location: { href: 'tauri://localhost/', origin: 'tauri://localhost' },
    $state: (x) => x,
    ...globals,
  })
  return exports
}

const extension = { extension: async () => '0.13.0', extensionFetch: () => { throw new Error('no') }, proxyBase: () => base, youtubeReadable: () => true }
const net = load('../src/lib/net.ts', { './i18n.svelte': { tr: (s) => s }, './extension': extension }, { fetch: () => Promise.reject(new Error('offline')) })

// viaWorker: under the loopback when the app gives one, else the Worker on the site's own origin.
assert.equal(net.viaWorker('https://api-v2.soundcloud.com/me?x=1'), '/x/api-v2.soundcloud.com/me?x=1')
base = BASE
assert.equal(net.viaWorker('https://api-v2.soundcloud.com/me?x=1'), `${BASE}/x/api-v2.soundcloud.com/me?x=1`)

// Media: googlevideo goes through the loopback in the app (readable, right headers); elsewhere as is.
const media = load('../src/lib/media.svelte.ts', { './extension': extension, './net': net }, { fetch: () => Promise.resolve() })
const yt = 'https://rr1---sn-x.googlevideo.com/videoplayback?id=1&itag=140'
assert.equal(media.reach(yt), `${BASE}/x/rr1---sn-x.googlevideo.com/videoplayback?id=1&itag=140`)
assert.equal(media.readable(media.reach(yt)), true, 'loopback media is CORS-readable')
// All media goes through the loopback in the app, so every <audio> the wave routes through Web
// Audio stays readable: an element once routed can't go back, and an unreadable stream would be silent.
assert.equal(media.reach('https://cf-media.sndcdn.com/a.mp3?p=1'), `${BASE}/x/cf-media.sndcdn.com/a.mp3?p=1`)
const ya = 'https://s82vla.storage.yandex.net/get-mp3/abc/def.mp3?track-id=1'
assert.equal(media.reach(ya), `${BASE}/x/s82vla.storage.yandex.net/get-mp3/abc/def.mp3?track-id=1`)
assert.equal(media.reach('https://example.com/a.mp3'), 'https://example.com/a.mp3', 'hosts the proxy does not serve stay as they are')
base = ''
assert.equal(media.reach(yt), yt, 'in a browser googlevideo stays direct')
assert.equal(media.reach(ya), ya, 'in a browser Yandex storage stays direct')
base = BASE

// The wave: captureStream where there is one; Web Audio only for loopback media (always readable,
// so a refusal can't silence the music); otherwise none.
const wave = load('../src/lib/waveRoute.ts', {})
assert.equal(wave.waveRoute(true, yt, ''), 'capture')
assert.equal(wave.waveRoute(false, `${BASE}/x/a.googlevideo.com/v`, BASE), 'source')
assert.equal(wave.waveRoute(false, 'blob:tauri://localhost/1f2e', BASE), 'source', 'hls.js (MediaSource) is same-origin, never tainted')
assert.equal(wave.waveRoute(false, yt, BASE), 'none', 'direct media is not routed through Web Audio')
assert.equal(wave.waveRoute(false, `${BASE}/x/a`, ''), 'none', 'no loopback, no Web Audio route')

// YouTube's formats: Opus first where it plays, AAC first where it doesn't; bitrate within each.
const formats = load('../src/lib/formats.ts', {})
const list = [
  { mimeType: 'audio/webm; codecs="opus"', bitrate: 160000, url: 'a' },
  { mimeType: 'audio/mp4; codecs="mp4a.40.2"', bitrate: 130000, url: 'b' },
  { mimeType: 'audio/webm; codecs="opus"', bitrate: 70000, url: 'c' },
  { mimeType: 'audio/mp4; codecs="mp4a.40.5"', bitrate: 50000, url: 'd' },
]
const everything = () => 'probably'
const noOpus = (t) => (t.includes('opus') ? '' : 'probably')
assert.equal(JSON.stringify(formats.orderAudio(list, everything).map((f) => f.url)), '["a","b","c","d"]')
assert.equal(JSON.stringify(formats.orderAudio(list, noOpus).map((f) => f.url)), '["b","d","a","c"]')

console.log('Desktop host: loopback base, media routing, wave route and format order passed')

// The web player can return session details in its own responses before any request uses them.
const captureScript = readFileSync(new URL('../../desktop/src/capture.js', import.meta.url), 'utf8')
function providerCapture(origin) {
  let answer
  const window = {
    __ycCapture: { sp: [], sc: [], am: [] },
    fetch: async () => answer,
  }
  vm.runInNewContext(captureScript, {
    window, URL, Headers, Request, XMLHttpRequest: class {},
    location: { origin, href: origin + '/' },
  })
  return {
    captured: window.__ycCaptured,
    fetch: async (url, body, status = 200) => {
      answer = new Response(JSON.stringify(body), { status })
      Object.defineProperty(answer, 'url', { value: url })
      const actual = await window.fetch(url)
      assert.equal(actual, answer, 'the provider keeps its own response')
      assert.deepEqual(await actual.json(), body, 'capture does not consume the provider response')
      await new Promise((resolve) => setImmediate(resolve))
    },
  }
}
const spotifyCapture = providerCapture('https://open.spotify.com')
const tokenUrl = 'https://open.spotify.com/api/token'
const clientUrl = 'https://clienttoken.spotify.com/v1/clienttoken'
await spotifyCapture.fetch(tokenUrl, { accessToken: 'guest', isAnonymous: true })
await spotifyCapture.fetch(tokenUrl, { accessToken: 'denied', isAnonymous: false }, 401)
await spotifyCapture.fetch('https://open.spotify.com.example.test/api/token', { accessToken: 'foreign', isAnonymous: false })
assert.equal(spotifyCapture.captured.spAuth, undefined)
await spotifyCapture.fetch(tokenUrl, { accessToken: 'account', isAnonymous: false })
await spotifyCapture.fetch(clientUrl, { granted_token: { token: 'client' } })
assert.equal(spotifyCapture.captured.spAuth, 'account')
assert.equal(spotifyCapture.captured.spClient, 'client')
const foreignCapture = providerCapture('https://example.test')
await foreignCapture.fetch(clientUrl, { granted_token: { token: 'foreign' } })
assert.equal(foreignCapture.captured.spClient, undefined)
console.log('Spotify desktop: same-page account response, client response, and scope passed')
