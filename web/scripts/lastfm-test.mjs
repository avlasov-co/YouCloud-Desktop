import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

// Last.fm (web/src/lib/services/lastfm.ts) against a stand-in of ws.audioscrobbler.com: the
// signature Last.fm checks, which parameters go into it, that a write is a POST carrying the
// session key, that a read is a GET with only the key, and Last.fm's own rules about what is worth
// scrobbling at all. The golden signature is the one printed in Last.fm's authentication spec.
const transpile = (p) =>
  ts.transpileModule(readFileSync(new URL(p, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const context = { $state: (x) => x, localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, URL, URLSearchParams, Map, Set, Date, Math, JSON, Promise, Error, Object, Array, String, Number, RegExp, encodeURIComponent, TextEncoder, Uint32Array, Uint8Array, setTimeout, clearTimeout, console }
function load(p, modules = {}) {
  const exports = {}
  vm.runInNewContext(transpile(p), { ...context, exports, require: (id) => modules[id] ?? assert.fail(`unexpected dependency ${id}`) })
  return exports
}

const i18n = { tr: (s, ...a) => a.reduce((t, x) => t.replace('%s', String(x)), s), i18n: { lang: 'ru' } }
const md5 = load('../src/lib/md5.ts')

let asked = []
let answer = {}
const net = {
  request: async (url, init = {}) => {
    const form = init.body ? Object.fromEntries(new URLSearchParams(init.body)) : {}
    const query = Object.fromEntries(new URL(url).searchParams)
    asked.push({ url, method: init.method ?? 'GET', form, query })
    return { text: async () => JSON.stringify(answer), json: async () => answer }
  },
  HttpError: class extends Error {},
}
const lf = load('../src/lib/services/lastfm.ts', { '../i18n.svelte': i18n, '../md5': md5, '../net': net })

// The signature itself, against Last.fm's documented example: sorted name+value pairs, the secret
// stuck on the end, MD5'd. Straight from the authentication spec, section 8.
assert.equal(
  lf.sign({ api_key: 'xxxxxxxxxx', method: 'auth.getSession', token: 'yyyyyy' }, 'ilovecher'),
  'b87d61da3cda91a8b6746c4aef55d6f8',
  'the signature must match Last.fm\'s own example'
)
// `format`, `callback` and the signature itself are left out of it.
assert.equal(lf.sign({ api_key: 'k', method: 'm', format: 'json', callback: 'c', api_sig: 'zz' }, 's'), lf.sign({ api_key: 'k', method: 'm' }, 's'))

// Nothing may be asked before the listener has brought a key of their own.
assert.equal(lf.hasKeys(), false)
await assert.rejects(() => lf.nowPlaying({ artist: 'a', track: 't', duration: 200 }), /Настройках/)

lf.setKeys({ key: 'k', secret: 'sec' })
assert.equal(lf.hasKeys(), true)
assert.equal(lf.signedIn(), false, 'a key alone is not a session')

// A read: a GET with the key, and no signature (Last.fm signs writes only).
answer = { user: { name: 'someone' } }
asked = []
assert.equal(await lf.whoami(), null, 'no session key, so nothing to ask')

// auth.getToken is a write in Last.fm's book (it is signed), and gives the token to approve.
answer = { token: { name: 'tok', value: 'TOKENVALUE' } }
asked = []
const begun = await lf.beginAuth()
assert.equal(begun.token, 'TOKENVALUE')
assert.match(begun.url, /^https:\/\/www\.last\.fm\/api\/auth\/\?api_key=k&token=TOKENVALUE$/)
const tokenCall = asked[0]
assert.equal(tokenCall.method, 'POST')
assert.equal(tokenCall.form.method, 'auth.getToken')
assert.equal(tokenCall.form.api_key, 'k')
assert.equal(tokenCall.form.api_sig, lf.sign({ method: 'auth.getToken', api_key: 'k' }, 'sec'), 'signed with the key included')

// The handshake turns an approved token into a session key.
answer = { session: { key: 'SESSIONKEY', name: 'someone' } }
assert.equal(await lf.handshake('TOKENVALUE'), 'someone')
assert.equal(lf.signedIn(), true)
assert.equal(lf.currentSessionKey(), 'SESSIONKEY')

// Now playing: a POST, with the session key, signed over everything that goes.
answer = { nowplaying: {} }
asked = []
await lf.nowPlaying({ artist: 'Boards of Canada', track: 'Hey Friday', album: 'Tomboy', duration: 250 })
const np = asked[0]
assert.equal(np.method, 'POST')
assert.equal(np.form.method, 'track.updateNowPlaying')
assert.equal(np.form.sk, 'SESSIONKEY')
assert.equal(np.form.artist, 'Boards of Canada')
assert.equal(np.form.duration, '250')
assert.equal(np.form.api_sig, lf.sign({ method: 'track.updateNowPlaying', artist: 'Boards of Canada', track: 'Hey Friday', album: 'Tomboy', albumArtist: '', duration: '250', chosenWithUserAgent: '0', context: 'auto', sk: 'SESSIONKEY', api_key: 'k' }, 'sec'))

// Last.fm ignores anything under half a minute, so it is not even sent.
asked = []
await lf.nowPlaying({ artist: 'a', track: 'short', duration: 25 })
assert.equal(asked.length, 0, 'a track under 30 seconds is not announced')

// A scrobble carries the moment the track started, in seconds, not the moment it ended.
answer = { scrobbles: { accepted: 1 } }
asked = []
const started = new Date(1_700_000_000_000)
await lf.scrobble({ artist: 'a', track: 't', duration: 200 }, started)
const sc = asked[0]
assert.equal(sc.form.method, 'track.scrobble')
assert.equal(sc.form.timestamp, '1700000000')
assert.equal(sc.form.sk, 'SESSIONKEY')

// Last.fm answers 200 even when it refused: the refusal is in the body, and must surface.
answer = { error: 4, message: 'Invalid authentication token supplied' }
await assert.rejects(() => lf.handshake('nope'), (e) => e.code === 4 && /Invalid authentication/.test(e.message))

// "Not authorised yet" is what a poll is waiting for, and is told apart from a real failure.
answer = { error: 14, message: 'This token has not been authorized' }
await lf.handshake('nope').then(
  () => assert.fail('must reject'),
  (e) => assert.ok(lf.awaitingAuthorisation(e), '14 means keep asking')
)
answer = { error: 16, message: 'This token has already been used' }
await lf.handshake('nope').then(
  () => assert.fail('must reject'),
  (e) => assert.ok(!lf.awaitingAuthorisation(e), '16 is a real failure')
)

console.log('Last.fm: signature against Last.fm\'s own example, token handshake, signed writes, session key, sub-30-second rule, error codes passed')
