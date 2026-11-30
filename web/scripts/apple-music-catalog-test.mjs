import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

// Apple Music ('am') in the catalog, and kept out of what the database and Android can't take:
// favorites (the table CHECKs four services) — while friends still see what plays.
const transpile = (p) =>
  ts.transpileModule(readFileSync(new URL(p, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
/** Anything not named: a callable that returns itself, however deep (supabase.auth.onAuthStateChange…). */
const deep = () => new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? undefined : deep()), apply: () => deep() })
const stub = (named = {}) => new Proxy(named, { get: (t, k) => (k in t ? t[k] : deep()) })
function load(p, modules = {}) {
  const exports = {}
  vm.runInNewContext(transpile(p), {
    exports,
    require: (id) => modules[id] ?? stub(),
    $state: (x) => x, $derived: (x) => x, $effect: Object.assign(() => {}, { root: () => {} }),
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: { origin: 'tauri://localhost', href: 'tauri://localhost/' },
    window: {}, document: { addEventListener() {}, visibilityState: 'visible' }, addEventListener() {},
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, URL, Map, Set, Date, Math, JSON, Promise, Error, Object, Array, String, Number, RegExp,
  })
  return exports
}

const i18n = { tr: (s) => s, i18n: { lang: 'ru' }, pluralWord: () => '' }
const catalog = load('../src/lib/catalog.ts', { './i18n.svelte': i18n })

// am parses
for (const id of ['am:t:1', 'am:lt:i.abc', 'am:al:2', 'am:a:3', 'am:p:pl.x', 'am:lp:p.y']) assert.equal(catalog.serviceOf(id), 'am', id)
assert.equal(catalog.serviceName('am'), 'Apple Music')
assert.equal(catalog.ALL_SERVICES.find((s) => s.id === 'am')?.short, 'AM')
// The lists the pages draw from stay as they were: Apple Music is shown only where the app has it (Task 6).
assert.equal(JSON.stringify(catalog.SERVICES.map((s) => s.id)), '["sc","ya","yt","sp"]', 'SERVICES unchanged')
assert.equal(catalog.serviceOf('sp:t:1'), 'sp', 'Spotify unchanged')

// am not favoritable
const favorites = load('../src/lib/favorites.svelte.ts', { './catalog': catalog, './i18n.svelte': i18n })
assert.equal(favorites.supportsFavorite('am'), false, 'the favorites table refuses Apple Music')
for (const s of ['sc', 'ya', 'yt']) assert.equal(favorites.supportsFavorite(s), true, `${s} unchanged`)

// now playing names it
const social = load('../src/lib/social.svelte.ts', { './catalog': catalog, './i18n.svelte': i18n })
assert.equal(social.nowPlayingService('am'), 'applemusic')
assert.equal(social.nowPlayingService('sp'), 'spotify', 'Spotify unchanged')

console.log('Apple Music catalog: ids, favorites kept out, now playing passed')
