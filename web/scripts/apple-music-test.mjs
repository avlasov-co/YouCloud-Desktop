import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

// Apple Music's service module (web/src/lib/services/applemusic.ts) against recorded-shape answers
// of Apple's API: the storefront first, the library a page at a time, library-only songs matched
// without an ISRC, catalog songs with one, sign-out on a refused user token, links, search, home.
const transpile = (p) =>
  ts.transpileModule(readFileSync(new URL(p, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const deep = () => new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? undefined : deep()), apply: () => deep() })
const stub = (named = {}) => new Proxy(named, { get: (t, k) => (k in t ? t[k] : deep()) })
const context = { $state: (x) => x, localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, URL, URLSearchParams, Map, Set, Date, Math, JSON, Promise, Error, Object, Array, String, Number, RegExp, encodeURIComponent, console }
function load(p, modules = {}) {
  const exports = {}
  vm.runInNewContext(transpile(p), { ...context, exports, require: (id) => modules[id] ?? stub() })
  return exports
}

const fixtures = JSON.parse(readFileSync(new URL('./fixtures/apple-music.json', import.meta.url), 'utf8'))
const i18n = { tr: (s, ...a) => a.reduce((t, x) => t.replace('%s', x), s), i18n: { lang: 'ru' }, pluralWord: () => '' }
const catalog = load('../src/lib/catalog.ts', { './i18n.svelte': i18n })
const accounts = load('../src/lib/accounts.svelte.ts')
class HttpError extends Error {
  constructor(status, body, url) {
    super(`HTTP ${status}`)
    Object.assign(this, { status, body, url })
  }
}
let asked = []
let refuse = null
let hold = null
const extension = {
  appleMusicSupported: () => true,
  extensionFetch: async (url, init = {}) => {
    const u = new URL(url)
    assert.equal(u.origin, 'https://api.music.apple.com', 'only ever asks api.music.apple.com')
    const path = u.pathname + u.search
    asked.push({ path, user: init.headers?.['music-user-token'] })
    if (hold) return hold(path)
    if (refuse && path.startsWith(refuse)) return new Response('{"errors":[]}', { status: 401 })
    const body = fixtures[path]
    return body ? new Response(JSON.stringify(body), { status: 200 }) : new Response('{"errors":[{"status":"404"}]}', { status: 404 })
  },
}
let matched = []
const audioMatch = { findAudio: async (t, o) => (matched.push({ t, o }), { url: 'https://audio/' + t.id, hls: false }), findAudioFailed: () => false, clearMatchCache() {} }
const am = load('../src/lib/services/applemusic.ts', {
  '../i18n.svelte': i18n,
  '../catalog': catalog,
  '../accounts.svelte': accounts,
  '../extension': extension,
  '../net': { HttpError },
  './audioMatch': audioMatch,
  './spotify': { getSpotifyAudioPriority: () => 'youtube' },
})
const signIn = () => accounts.setAppleMusic({ token: 'desktop-am-web', storefront: '' })

// storefront first
signIn()
asked = []
await am.search('band')
assert.equal(asked[0].path, '/v1/me/storefront', 'the storefront is asked first')
assert.equal(asked[1].path, '/v1/catalog/es/search?term=band&types=songs%2Calbums%2Cartists%2Cplaylists&limit=25', 'catalog paths use its id')
assert.equal(accounts.accounts.am.storefront, 'es', 'and it is kept')
assert.equal(asked[0].user, 'desktop-am-web', 'the user token goes with /v1/me/')

// search
asked = []
const found = await am.search('band')
assert.equal(asked.length, 1, 'no second storefront ask')
assert.deepEqual([...found.tracks], ['am:t:222'])
assert.deepEqual([...found.albums], ['am:al:100'])
assert.deepEqual([...found.artists], ['am:a:789'])
assert.deepEqual([...found.playlists], ['am:p:pl.abc'])
const hit = catalog.track('am:t:222')
assert.equal(hit.duration, 150, 'durationInMillis → seconds')
assert.equal(hit.am.isrc, 'USAB12300002', 'catalog song carries isrc')
assert.equal(hit.am.catalog, true)
assert.equal(hit.cover, 'https://is1.mzstatic.com/b/300x300bb.jpg', 'artwork template filled')
assert.equal(hit.artists[0].id, 'am:a:789')

// library pages by offset
asked = []
const lib = await am.library()
assert.deepEqual(asked.map((a) => a.path).filter((p) => p.startsWith('/v1/me/library/songs')), ['/v1/me/library/songs?limit=100&offset=0&include=catalog', '/v1/me/library/songs?limit=100&offset=100&include=catalog'], 'a page at a time, by offset, to the total')
assert.deepEqual([...lib.likedIds], ['am:lt:i.lib1', 'am:t:111', 'am:lt:i.lib3'])

// The hub asks for collection metadata. Tracks and further pages wait for user action.
fixtures['/v1/me/library/playlists?limit=100'] = {
  data: [{ id: 'p.saved', type: 'library-playlists', attributes: { name: 'Saved playlist' } }],
}
fixtures['/v1/me/library/albums?limit=100'] = {
  data: [{ id: 'l.first', type: 'library-albums', attributes: { name: 'First saved album' } }],
  next: '/v1/me/library/albums?offset=100',
}
fixtures['/v1/me/library/albums?limit=100&offset=100'] = {
  data: [{ id: 'l.second', type: 'library-albums', attributes: { name: 'Second saved album' } }],
}
asked = []
const hubCatalog = catalog.createCatalog()
const firstLibraryPage = await am.libraryPage(hubCatalog)
assert.equal(firstLibraryPage.songs, 'am:library')
assert.equal(hubCatalog.set('am:library').loaded, undefined)
assert.ok(firstLibraryPage.collections.includes('am:lal:l.first'))
assert.ok(firstLibraryPage.collections.some((id) => id.startsWith('am:lp:')))
assert.ok(asked.every(({ path }) => !path.includes('/songs') && !path.includes('offset=')))
asked = []
const nextLibraryPage = await firstLibraryPage.next(hubCatalog)
assert.deepEqual([...nextLibraryPage.collections], ['am:lal:l.second'])
assert.deepEqual(asked.map(({ path }) => path), ['/v1/me/library/albums?limit=100&offset=100'])
assert.equal(nextLibraryPage.next, undefined)

// library-only song matches without isrc
const upload = catalog.track('am:lt:i.lib1')
assert.equal(upload.am.catalog, false)
assert.equal(upload.am.isrc, undefined)
assert.equal(upload.duration, 61)
matched = []
await am.stream(upload)
assert.equal(matched[0].o.isrc, undefined, 'matched without an ISRC')
assert.match(matched[0].o.noSourcesError, /Apple Music/)
const fromCatalog = catalog.track('am:t:111')
assert.equal(fromCatalog.am.isrc, 'USAB12300001', 'a library song in the catalog takes the catalog ISRC')
assert.equal(fromCatalog.duration, 201, 'rounded seconds')
await am.stream(fromCatalog)
assert.equal(matched[1].o.isrc, 'USAB12300001')

// resolve links
asked = []
assert.deepEqual({ ...(await am.resolve('https://music.apple.com/es/album/x/123?i=456')) }, { kind: 'track', id: 'am:t:456' })
assert.deepEqual({ ...(await am.resolve('https://music.apple.com/es/playlist/x/pl.abc')) }, { kind: 'set', id: 'am:p:pl.abc' })
assert.deepEqual({ ...(await am.resolve('https://music.apple.com/es/artist/x/789')) }, { kind: 'artist', id: 'am:a:789' })
assert.deepEqual({ ...(await am.resolve('https://music.apple.com/es/album/x/123')) }, { kind: 'set', id: 'am:al:123' })
assert.equal(await am.resolve('https://music.apple.com/es/browse'), null)

// home
asked = []
const sections = await am.home()
assert.deepEqual(asked.map((a) => a.path).sort(), ['/v1/me/recent/played?limit=10', '/v1/me/recommendations?limit=10'])
assert.equal(sections[0].title, 'Made for You')
assert.deepEqual([...sections[0].sets], ['am:p:pl.pm1', 'am:al:100'])
assert.deepEqual([...sections[1].sets], ['am:lp:p.lib9', 'am:al:101'])

// Desktop web sign-ins reuse one native token handle. A late refusal from a previous
// listener must not sign out the new listener.
let release
hold = () => new Promise((resolve) => { release = resolve })
signIn()
const previousCheck = am.account()
hold = null
signIn()
release(new Response('{"errors":[]}', { status: 401 }))
await assert.rejects(previousCheck, /Аккаунт изменился/)
assert.equal(accounts.accounts.am?.token, 'desktop-am-web')

// expired user token signs out
refuse = '/v1/me/'
await assert.rejects(() => am.checkSession(), /Apple Music/)
assert.equal(accounts.accounts.am, null, 'a refused user token signs out')
refuse = null
console.log('Apple Music: storefront, library paging, library-only matching, isrc, sign-out, links, search, home passed')
