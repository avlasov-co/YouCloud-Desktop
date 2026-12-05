import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

// Tidal (web/src/lib/services/tidal.ts) against recorded-shape answers of its API: that PKCE
// really sends a challenge and proves it with the verifier when the code comes back, that a token
// that has run out is refreshed before anything is asked with it, that the lossless stream is the
// one taken, that a 401 signs the listener out rather than failing quietly, and that links and
// search turn into the app's own ids. No account and no network are used.
const transpile = (p) =>
  ts.transpileModule(readFileSync(new URL(p, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const context = {
  $state: (x) => x, btoa: (s) => Buffer.from(s, 'binary').toString('base64'), localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  URL, URLSearchParams, Map, Set, Date, Math, JSON, Promise, Error, Object, Array, String, Number, RegExp, encodeURIComponent, TextEncoder, Uint8Array, Uint16Array, Uint32Array, console,
}
function load(p, modules = {}) {
  const exports = {}
  vm.runInNewContext(transpile(p), { ...context, exports, require: (id) => modules[id] ?? assert.fail(`unexpected dependency ${id}`) })
  return exports
}

// A real SHA-256 and a real random, so PKCE is exercised rather than stubbed.
const { createHash, randomFillSync } = await import('node:crypto')
context.crypto = {
  getRandomValues: (a) => randomFillSync(a),
  subtle: { digest: async (_alg, data) => new Uint8Array(createHash('sha256').update(Buffer.from(data)).digest()) },
}

const i18n = { tr: (s, ...a) => a.reduce((t, x) => t.replace('%s', String(x)), s), i18n: { lang: 'ru' } }
const catalog = load('../src/lib/catalog.ts', { './i18n.svelte': i18n })
const accounts = load('../src/lib/accounts.svelte.ts')

let asked = []
let answers = new Map()
let status = 200
const net = {
  request: async (url, init = {}) => {
    asked.push({ url, method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body })
    for (const [match, body] of answers) if (url.includes(match)) return { ok: status === 200, status, json: async () => body, text: async () => JSON.stringify(body) }
    return { ok: status === 200, status, json: async () => ({}), text: async () => '{}' }
  },
  HttpError: class HttpError extends Error { constructor(s, b, u) { super(`HTTP ${s}`); Object.assign(this, { status: s, body: b, url: u }) } },
}
const ti = load('../src/lib/services/tidal.ts', { '../i18n.svelte': i18n, '../accounts.svelte': accounts, '../catalog': catalog, '../net': net })

// --- PKCE: the challenge goes out with the request, the verifier comes back with the code.
const url = await ti.authUrl()
const q = new URL(url).searchParams
assert.equal(q.get('code_challenge_method'), 'S256', 'Tidal must be told how the challenge was made')
assert.equal(q.get('response_type'), 'code')
assert.ok(q.get('code_challenge')?.length >= 43, 'a base64url SHA-256 is 43 characters')
assert.ok(q.get('state'), 'a state, so a reply can be matched to this attempt')
assert.match(url, /^https:\/\/auth\.tidal\.com\/protocol\/openid-connect\/auth/)

// The token exchange: the verifier that matches the challenge is what proves it was the same app.
answers.set('/token', { access_token: 'AT', refresh_token: 'RT', expires_in: 1800 })
await ti.exchange('THECODE')
const tokenCall = asked.at(-1)
const form = new URLSearchParams(tokenCall.body)
assert.equal(form.get('grant_type'), 'authorization_code')
assert.equal(form.get('code'), 'THECODE')
assert.equal(form.get('code_verifier')?.length, 64, 'the verifier is 32 bytes in hex')
// The verifier really is what the challenge was made from.
const expect = Buffer.from(createHash('sha256').update(form.get('code_verifier')).digest()).toString('base64url')
assert.equal(expect, q.get('code_challenge'), 'the verifier must match the challenge that went out')
assert.equal(accounts.accounts.ti.token, 'AT')
assert.equal(accounts.accounts.ti.refresh, 'RT')

// Signed-in calls carry the bearer token.
answers.set('/search', { tracks: { items: [{ id: 1234, title: 'Night', duration: 240, artists: [{ id: 7, name: 'Lumen' }], album: { id: 90, title: 'Harbour' }, cover: 'aabb-ccdd', mediaMetadata: { streamPreferences: { playbackModeList: ['LOW', 'HIGH', 'LOSSLESS', 'HI_RES_LOSSLESS'] } } }] } })
const found = await ti.search('muse')
assert.equal(found.tracks.join(), 'ti:t:1234')
assert.equal(asked.at(-1).headers.authorization, 'Bearer AT', 'every call carries the token')
const t = catalog.defaultCatalog.track('ti:t:1234')
assert.equal(t.title, 'Night')
assert.equal(t.duration, 240)
assert.equal(t.service, 'ti')
assert.equal(t.ti.lossless, true, 'a track offered as hi-res is lossless')
assert.match(t.link, /^https:\/\/tidal\.com\/track\/1234$/)

// The stream: the lossless manifest is the one taken, before the lossy ones are even asked for.
answers.set('/tracks/1234/playbackinfopostpaywall', { manifests: { mimeType: 'audio/flac', urls: ['https://audio-saas.tidal.com/flac/file.flac'], bitDepth: 24, sampleRate: 96000, audioMode: 'HI_RES' } })
asked = []
const stream = await ti.stream(t)
assert.equal(stream.url, 'https://audio-saas.tidal.com/flac/file.flac')
assert.equal(stream.hls, false, 'a FLAC manifest is the file itself, not a playlist of pieces')
assert.ok(asked[0].url.includes('audioMode=HI_RES_LOSSLESS'), 'asks for the best first')

// A DASH manifest is pieces, and says so.
answers.set('/tracks/1234/playbackinfopostpaywall', { manifests: { mimeType: 'application/dash+xml', urls: ['https://audio-saas.tidal.com/dash/file.mpd'] } })
assert.equal((await ti.stream(t)).hls, true, 'a DASH manifest is a playlist the player follows')

// Quality is read from what Tidal offers, not assumed.
assert.equal(ti.bestQuality(['LOW', 'HIGH']).lossless, false)
assert.equal(ti.bestQuality(['LOW', 'HIGH']).label, '320 кбит')
assert.equal(ti.bestQuality(['LOW', 'LOSSLESS']).label, 'FLAC 16/44.1')
assert.equal(ti.bestQuality(['LOW'], { bitDepth: 24, sampleRate: 192000, audioMode: 'FLAC' }).lossless, true, 'a FLAC audioMode is hi-res even if the list is short')

// A token that has run out is refreshed before anything is asked with it.
accounts.setTidal({ token: 'OLD', refresh: 'RT', expiresAt: Date.now() - 1000, clientId: 'cid' })
answers.set('/token', { access_token: 'FRESH', refresh_token: 'RT2', expires_in: 1800 })
asked = []
await ti.search('again')
assert.equal(asked[0].url.includes('/token'), true, 'refreshes first')
assert.equal(new URLSearchParams(asked[0].body).get('grant_type'), 'refresh_token')
assert.equal(accounts.accounts.ti.token, 'FRESH')
assert.equal(asked.at(-1).headers.authorization, 'Bearer FRESH', 'asks with the fresh one')

// A refused token signs the listener out rather than failing quietly.
status = 401
await ti.search('muse').then(() => assert.fail('must reject'), () => {})
assert.equal(accounts.accounts.ti, null, 'a 401 means the session is gone')
status = 200
accounts.setTidal({ token: 'AT', refresh: '', expiresAt: Date.now() + 600_000 })

// Links come back as the app's own ids, in any of the shapes Tidal shares them in.
{ const r = await ti.resolve('https://tidal.com/track/42'); assert.equal(r.kind, 'track'); assert.equal(r.id, 'ti:t:42') }
{ const r = await ti.resolve('https://listen.tidal.com/album/42'); assert.equal(r.kind, 'set'); assert.equal(r.id, 'ti:al:42') }
{ const r = await ti.resolve('https://tidal.com/intl/playlist/42'); assert.equal(r.kind, 'set'); assert.equal(r.id, 'ti:pl:42') }
{ const r = await ti.resolve('https://tidal.com/artist/42'); assert.equal(r.kind, 'artist'); assert.equal(r.id, 'ti:a:42') }
assert.equal(await ti.resolve('https://example.com/track/42'), null)

// Favorites are paged, and stop when a page comes back short.
answers.set('/users/current/favorites/tracks', { items: [{ item: { id: 1, title: 'One', artists: [], duration: 100 } }], totalNumber: 1 })
const lib = await ti.library(catalog.defaultCatalog)
assert.equal(lib.likedIds.join(), 'ti:t:1')

console.log('Tidal: PKCE challenge and verifier, bearer token, refresh before an expired ask, lossless-first stream, DASH as pieces, quality from what is offered, 401 signs out, links, favorites passed')
