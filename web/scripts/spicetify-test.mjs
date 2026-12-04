import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

// A DOM small enough to run an extension in: stylesheets, a head to put them in, and a store.
const styles = []
const head = {
  children: [],
  appendChild(node) {
    this.children.push(node)
    if (node.tagName === 'STYLE') styles.push(node)
    return node
  },
  removeChild(node) {
    this.children = this.children.filter((n) => n !== node)
    if (node.tagName === 'STYLE') styles.splice(styles.indexOf(node), 1)
  },
  querySelectorAll(selector) {
    return this.children.filter((n) => selector === 'style[data-yc-ext]' && n.tagName === 'STYLE' && n.dataset.ycExt)
  },
}
const document = {
  documentElement: {},
  head,
  createElement(tag) {
    const node = { tagName: tag.toUpperCase(), dataset: {}, textContent: '' }
    node.remove = () => head.removeChild(node)
    return node
  },
}
const stash = new Map()
const localStorage = {
  getItem: (key) => stash.get(key) ?? null,
  setItem: (key, value) => stash.set(key, String(value)),
  removeItem: (key) => stash.delete(key),
}
const removed = []
const toasts = []

// The player the runtime is allowed to see: what it reads, and what it is allowed to change.
const state = {
  track: null,
  playing: false,
  position: 0,
  duration: 0,
  volume: 1,
  shuffle: false,
  repeat: 'off',
}
const calls = []
const player = state
const imports = {
  './state.svelte': {
    currentTrack: () => state.track,
    player,
    next: () => calls.push('next'),
    prev: () => calls.push('prev'),
    seek: (at) => calls.push(`seek:${at}`),
    toggle: () => {
      state.playing = !state.playing
      calls.push('toggle')
    },
  },
  './extension': { desktopHost: () => true, extensionCall: async () => null },
  './i18n.svelte': { tr: (s, ...args) => s.replace(/%s/g, () => String(args.shift() ?? '')) },
  './toast.svelte': { toast: (text) => toasts.push(text) },
}

// Read at call time, so a test can swap what fetch does after a module has been loaded.
const net = { fetch: (...args) => globalThis.fetch(...args) }

let page = null

function load(path, globals = {}) {
  const exports = {}
  const source = readFileSync(new URL(path, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
  const context = vm.createContext({ exports, require: (id) => imports[id] ?? {}, document, localStorage, console, setTimeout, setInterval, clearInterval, fetch: (...args) => net.fetch(...args), URL, Response, ...globals })
  // An extension written for Spotify reaches for `window` and for a global `Spicetify`, so the
  // page has to offer both; a bare sandbox would fail every extension ever published.
  context.window = context
  context.globalThis = context
  page = context
  vm.runInContext(outputText, context)
  return exports
}

const spicetify = load('../src/lib/spicetify.ts')
imports['./spicetify'] = spicetify
const extensions = load('../src/lib/extensions.ts')
const Spicetify = spicetify.Spicetify
// The watch loop is what makes the events fire; a test has to start it and end it.
const stopWatch = spicetify.startSpicetifyWatch()

const track = {
  id: 'sp:t:2JRo0gjbX4GrCqBYdRohoo',
  service: 'sp',
  title: 'Медленные реки',
  artists: [{ name: 'Аигел' }, { name: 'Гречка' }],
  album: { title: 'Пустой' },
  cover: 'https://example.test/cover.jpg',
  duration: 213.7,
  link: 'https://open.spotify.com/track/2JRo0gjbX4GrCqBYdRohoo',
  sp: { id: '2JRo0gjbX4GrCqBYdRohoo', uri: 'spotify:track:2JRo0gjbX4GrCqBYdRohoo' },
}

// The track shape an extension expects: flat string metadata, and the URI to ask for more.
state.track = track
state.duration = 213.7
state.position = 42.9
let got = Spicetify.Player.getTrack()
assert.equal(got.uri, 'spotify:track:2JRo0gjbX4GrCqBYdRohoo')
assert.equal(got.metadata.track_name, 'Медленные реки')
assert.equal(got.metadata.artist_name, 'Аигел, Гречка')
assert.equal(got.metadata.album_name, 'Пустой')
assert.equal(got.metadata.image_xl_url, 'https://example.test/cover.jpg')
assert.equal(got.metadata.duration, '213700', 'Spotify metadata is in milliseconds')
assert.equal(got.metadata.is_local, 'false')
assert.equal(Spicetify.Player.getProgress(), 42900, 'progress is milliseconds, not seconds')
assert.equal(Spicetify.Player.getDuration(), 213700)
assert.equal(Spicetify.Player.getProgressSeconds(), 42)
assert.equal(Spicetify.Player.getDurationSeconds(), 213)
assert.ok(Math.abs(Spicetify.Player.getProgressPercent() - 20.07) < 0.01)
assert.equal(Spicetify.Status.currentTrack.uri, got.uri)
assert.equal(Spicetify.Status.isPlaying, false)

// Nothing playing is null, not a crash: plenty of extensions load before the first track.
state.track = null
assert.equal(Spicetify.Player.getTrack(), null)
state.track = track

// Playback controls go to this app's player, in its own units.
Spicetify.Player.setProgress(30_000)
Spicetify.Player.setVolume(40)
assert.deepEqual(calls, ['seek:30'], "a progress set is a seek, back in the player's seconds")
assert.equal(state.volume, 0.4, 'Spicetify speaks percent, the player a fraction')
Spicetify.Player.back()
Spicetify.Player.forward()
Spicetify.Player.togglePlay()
assert.deepEqual(calls.slice(1), ['prev', 'next', 'toggle'])
assert.equal(Spicetify.Player.isPlaying(), true)
Spicetify.Player.pause()
assert.equal(Spicetify.Player.isPlaying(), false, 'pause only pauses')
Spicetify.Player.play()
assert.equal(Spicetify.Player.isPlaying(), true)

// Events: an extension registers the same names it uses in Spotify, and hears the track change.
const seen = []
const kept = []
const onPause = (playing) => seen.push(`playpause:${playing}`)
const onSong = (t) => seen.push(`songchange:${t.metadata.track_name}`)
const onKept = (t) => kept.push(t.metadata.track_name)
Spicetify.Player.addEventListener('songchange', onSong)
Spicetify.Player.addEventListener('songchange', onKept)
Spicetify.Player.addEventListener('playpause', onPause)
let ticked = 0
Spicetify.Player.ticker.addCallback(() => ticked++)

// The watch loop is a timer, so it needs real time to run at least once.
await new Promise((resolve) => setTimeout(resolve, 400))
assert.ok(ticked > 0, 'the ticker runs')
assert.ok(seen.includes('songchange:Медленные реки'), 'a track change is heard')
Spicetify.Player.removeEventListener('songchange', onSong)
state.track = { ...track, id: 'sp:t:other', title: 'Другая' }
state.playing = true
await new Promise((resolve) => setTimeout(resolve, 400))
assert.deepEqual(kept, ['Медленные реки', 'Другая'], 'a listener that stays registered keeps hearing')
assert.ok(!seen.some((s) => s === 'songchange:Другая'), 'a removed listener stops hearing')
assert.ok(seen.includes('playpause:true'), 'and a play/pause change is its own event')

// An extension that throws is the app's problem to report, not the next extension's.
const noisy = () => {
  throw new Error('boom')
}
Spicetify.Player.addEventListener('playpause', noisy)
Spicetify.Player.removeEventListener('playpause', onPause)

// CosmosAsync is Spotify-internal; saying so beats an empty object and a blank panel.
await assert.rejects(() => Spicetify.CosmosAsync.get('xp://track'), /Platform\.Fetch/)

// The one route to the API an extension has here is the app's own fetch, with a parsed body.
let asked = ''
net.fetch = async (url) => {
  asked = String(url)
  return new Response(JSON.stringify({ ok: 1 }), { status: 200, headers: { 'x-test': '1' } })
}
const fetched = await Spicetify.Platform.Fetch('https://api.example.test/one')
assert.equal(asked, 'https://api.example.test/one')
assert.equal(fetched.status, 200)
assert.equal(JSON.stringify(fetched.data), '{"ok":1}', 'a JSON body arrives parsed')
assert.ok(fetched.headers.some(([k]) => k === 'x-test'), 'and the headers come along')
net.fetch = (...args) => globalThis.fetch(...args)

// addCSS is for an extension's own stylesheet, and removeCSS takes it away again.
const style = Spicetify.addCSS('.x { color: red }')
assert.ok(styles.includes(style))
Spicetify.removeCSS(style)
assert.ok(!styles.includes(style))

// The parts that belong to Spotify's interface stay absent: a stub would let an extension draw
// nothing at all instead of telling the listener what happened.
for (const absent of ['ColorRes', 'React', 'Panel', 'ContextMenu', 'Apps', 'getCustomColor']) {
  assert.equal(Spicetify[absent], undefined, `${absent} is not faked`)
}

// --------------------------------------------------------------------------- the extension loader

const manifest = (name, extra = {}) => ({ name, description: 'тест', ...extra })
const dir = '/tmp/yc-test/extensions'
const installed = []

function item(folder, extra = {}) {
  return {
    folder,
    name: folder,
    description: '',
    enabled: true,
    problem: null,
    main: null,
    usercss: null,
    ...extra,
  }
}

// The app answers these two separately: the card reads the inventory, and only the extensions
// worth running come back with their sources. A test that lumped them together would never notice
// a loader reading sources the inventory does not carry.
const strip = ({ mainSource, cssSource, ...rest }) => rest
imports['./extension'].extensionCall = async (name, _timeout, args) => {
  if (name === 'sp-ext-list') return { items: installed.map(strip), dir }
  if (name === 'sp-ext-enabled') return installed.filter((i) => i.enabled && !i.problem).map((i) => ({ ...i }))
  if (name === 'sp-ext-toggle') {
    for (const i of installed) if (i.folder === args.folder) i.enabled = args.enabled
    return { ok: true }
  }
  if (name === 'sp-ext-remove') {
    installed.splice(installed.findIndex((i) => i.folder === args.folder), 1)
    return { ok: true }
  }
  if (name === 'sp-ext-install') return { folder: args.repo.split('/')[1] }
  if (name === 'sp-ext-browse') return { items: [{ repo: 'spicetify/shadowify', name: 'Shadowify', description: 'gapless', stars: 900 }], total: 1 }
  throw new Error(`unexpected call ${name}`)
}

installed.push(
  item('good', { main: 'main.js', mainSource: 'window.__ycGood = (Spicetify.Player.getDuration())' }),
  item('styled', { usercss: 'usercss.css', cssSource: '.yc-styled { display: none }' }),
  item('dom-bound', { main: 'main.js', mainSource: 'const bar = document.querySelector(".main-view-container"); Spicetify.React.createElement("div")' }),
  item('broken-manifest', { problem: 'usercss.css is named by the manifest but is not in the folder' }),
  item('throws', { main: 'main.js', mainSource: 'throw new Error("no good")' }),
)

const out = await extensions.load()
assert.equal(out.ran.get('good'), 'good', 'an extension that uses what exists here runs')
assert.equal(page.__ycGood, 213700, 'and it sees the player through the global Spicetify')
assert.equal(out.ran.get('styled'), 'styled', 'a stylesheet-only extension counts as run')
assert.ok(styles.some((s) => s.dataset.ycExt === 'styled'), 'and is in the page')
assert.equal(out.ran.has('dom-bound'), false, 'one that reaches for Spotify is not run')
assert.match(out.broken.get('dom-bound'), /Spicetify\.React/, 'and says which part it reached for')
assert.match(out.broken.get('broken-manifest'), /manifest/, 'a manifest naming a missing file is reported')
assert.match(out.broken.get('throws'), /no good/, 'an extension that throws is reported, not swallowed')

// A reload does not stack stylesheets, and the listener's own switch is respected.
const before2 = styles.filter((s) => s.dataset.ycExt === 'styled').length
await extensions.load()
assert.equal(styles.filter((s) => s.dataset.ycExt === 'styled').length, before2, 'stylesheets do not stack across a reload')

await extensions.setEnabled('good', false)
assert.equal(installed.find((i) => i.folder === 'good').enabled, false)
const off = await extensions.load()
assert.equal(off.ran.has('good'), false, 'a switched-off extension does not run')
await extensions.setEnabled('good', true)
assert.equal((await extensions.load()).ran.has('good'), true, 'and back on it does')

// Marketplace calls reach the app and come back shaped for the card.
const found = await extensions.browse('shadow')
assert.equal(found.items[0].repo, 'spicetify/shadowify')
assert.equal((await extensions.install('spicetify/new-one')).folder, 'new-one')
await extensions.remove('styled')
assert.equal(installed.some((i) => i.folder === 'styled'), false)
assert.equal((await extensions.list()).items.length, installed.length)

// Without the desktop app there is nothing to ask, and nothing is asked.
imports['./extension'].desktopHost = () => false
assert.equal(await extensions.list(), null)
assert.equal(await extensions.browse('x'), null)
assert.equal(await extensions.install('a/b'), null)

stopWatch()
console.log('Spicetify runtime: track shape, controls, events, ticker, fetch, CSS, unsupported detection, marketplace calls passed')
