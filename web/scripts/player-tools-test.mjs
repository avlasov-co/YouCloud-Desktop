import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

// The player's own small tools: the equalizer's maths, the sleep timer's counting, and the shared
// Web Audio graph's wiring. All three are pure enough to check here, which is the point of keeping
// them apart from the DOM.

const load = (path, globals = {}) => {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
  const exports = {}
  vm.runInNewContext(outputText, { exports, require: () => ({}), ...globals })
  return exports
}

const store = new Map()
const localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) }

// — equalizer —
const eq = load('../src/lib/equalizer.ts', { localStorage })
assert.equal(eq.BAND_COUNT, eq.BAND_HZ.length, 'one gain per band')
// The modules run in their own realm, so their arrays are not this realm's Array; Array.from makes
// a local copy before a strict comparison.
const local = (a) => Array.from(a)
assert.deepEqual(local(eq.filtersFor(new Array(10).fill(0)).map((f) => f.type)), ['lowshelf', ...Array(8).fill('peaking'), 'highshelf'], 'shelves at the ends, peaks between')
assert.deepEqual(local(eq.filtersFor(new Array(10).fill(0)).map((f) => f.frequency)), [...eq.BAND_HZ], 'each band sits on its own frequency')
assert.equal(eq.clampDb(40), eq.MAX_DB, 'a gain past the range is pulled back in')
assert.equal(eq.clampDb(-40), -eq.MAX_DB)
assert.equal(eq.clampDb(NaN), 0, 'junk is flat, not a broken filter')
assert.equal(eq.isOn(new Array(10).fill(0)), false, 'all zeros leaves the sound a straight wire')
assert.equal(eq.isOn([0, 0, 3, 0, 0, 0, 0, 0, 0, 0]), true)
assert.equal(eq.filtersFor([0, 0, 30, 0, 0, 0, 0, 0, 0, 0])[2].gain, eq.MAX_DB, 'a moved band carries the clamped gain')
for (const [name, gains] of Object.entries(eq.PRESETS)) {
  assert.equal(gains.length, eq.BAND_COUNT, `preset ${name} has one gain per band`)
  assert.ok(gains.every((g) => Math.abs(g) <= eq.MAX_DB), `preset ${name} stays in range`)
}
assert.deepEqual(local(eq.load()), local(eq.PRESETS.flat), 'nothing saved is flat')
eq.save(eq.PRESETS.bass)
assert.deepEqual(local(eq.load()), local(eq.PRESETS.bass), 'a preset comes back as it went in')
localStorage.setItem('yc.eq', 'not json')
assert.deepEqual(local(eq.load()), local(eq.PRESETS.flat), 'a broken save is flat rather than broken')
localStorage.setItem('yc.eq', JSON.stringify([99, -99]))
assert.deepEqual(local(eq.load()), [eq.MAX_DB, -eq.MAX_DB, 0, 0, 0, 0, 0, 0, 0, 0], 'a hand-edited save is clamped and padded')
localStorage.removeItem('yc.eq')

// — sleep timer —
const sleep = load('../src/lib/sleepTimer.ts', { localStorage })
const t0 = 1_700_000_000_000
assert.equal(sleep.remaining(sleep.OFF, t0), null, 'no timer has no time left')
assert.equal(sleep.tick(sleep.OFF, t0 + 1e9), false, 'no timer never fires')
const half = sleep.startMinutes(30, t0)
assert.equal(sleep.remaining(half, t0), 1800, 'half an hour is 1800 seconds')
assert.equal(sleep.remaining(half, t0 + 15 * 60_000), 900, 'it counts down')
assert.equal(sleep.tick(half, t0 + 29 * 60_000), false, 'not yet')
assert.equal(sleep.tick(half, t0 + 30 * 60_000), true, 'it fires at the end')
assert.equal(sleep.remaining(half, t0 + 90 * 60_000), 0, 'it never reads negative')
assert.equal(sleep.tick(half, t0 + 90 * 60_000), true, 'a timer that ran out while the app was closed still fires')
const three = sleep.startTracks(3)
assert.equal(sleep.tracksLeft(three), 3)
let s = three
for (const [n, stop] of [[1, false], [2, false], [3, true]]) {
  const r = sleep.trackFinished(s)
  s = r.state
  assert.equal(r.stop, stop, `the ${n}th track of three`)
}
assert.equal(sleep.tracksLeft(s), 0)
assert.equal(sleep.trackFinished(half).stop, false, 'a time timer does not count tracks')
assert.equal(sleep.format(0), '0:00')
assert.equal(sleep.format(754), '12:34')
assert.equal(sleep.format(3723), '1:02:03')
sleep.save(three)
assert.equal(JSON.stringify(sleep.load()), JSON.stringify({ mode: 'tracks', startedAt: 0, amount: 3, played: 0 }), 'a timer survives a reload')
sleep.save(sleep.OFF)
assert.equal(store.has('yc.sleep'), false, 'turning it off forgets it')
localStorage.setItem('yc.sleep', JSON.stringify({ mode: 'time', amount: 0 }))
assert.equal(JSON.stringify(sleep.load()), JSON.stringify(sleep.OFF), 'a timer with no length is no timer')
localStorage.removeItem('yc.sleep')

// — crossfade —
const fade = load('../src/lib/crossfade.ts', { localStorage })
assert.equal(fade.load(), 0, 'crossfade is off until asked for')
assert.equal(fade.shouldStart(0, 1, true, false), false, 'off is off')
assert.equal(fade.shouldStart(5, 30, true, false), false, 'nowhere near the end, no fade')
assert.equal(fade.shouldStart(5, 4, true, false), true, 'four seconds left of a five-second fade')
assert.equal(fade.shouldStart(5, 4, false, false), false, 'nothing ready, no fade')
assert.equal(fade.shouldStart(5, 4, true, true), false, 'a broadcast has no end to fade out of')
assert.equal(fade.shouldStart(5, NaN, true, false), false, 'no known length, no fade')
assert.equal(fade.shouldStart(5, 0, true, false), false, 'a track that already ended is not a fade')
const f0 = fade.fadeAt(6, 0)
assert.equal(f0.out, 1, 'a fade starts with the old track full')
assert.equal(f0.in, 0, 'and the new one silent')
const fEnd = fade.fadeAt(6, 6)
assert.equal(fEnd.out, 0, 'it ends the other way round')
assert.equal(fEnd.in, 1)
assert.equal(fade.fadeDone(f0), false)
assert.equal(fade.fadeDone(fEnd), true)
const mid = fade.fadeAt(6, 3)
assert.ok(Math.abs(mid.in - Math.SQRT1_2) < 1e-9 && Math.abs(mid.out - Math.SQRT1_2) < 1e-9, 'halfway, both are at equal power')
// Equal power: two tracks at these volumes add up to about one track's worth of power, not less.
for (const t of [0.2, 0.5, 0.8]) {
  const f = fade.fadeAt(10, t * 10)
  assert.ok(Math.abs(f.in * f.in + f.out * f.out - 1) < 1e-9, `power holds at t=${t}`)
}
assert.equal(fade.fadeAt(6, 99).t, 1, 'a late frame clamps rather than overshoots')
fade.save(8)
assert.equal(fade.load(), 8, 'the choice is kept')
fade.save(0)
assert.equal(fade.load(), 0, 'and turning it off is kept')
localStorage.setItem('yc.crossfade', '7')
assert.equal(fade.load(), 0, 'a length nobody offered is off')
localStorage.removeItem('yc.crossfade')

// — the shared graph — a small fake AudioContext, so the wiring is checked and not the browser.
function fakeAudio() {
  const made = []
  const node = (kind) => {
    const n = { kind, out: [], connect: (to) => n.out.push(to), disconnect: () => (n.out.length = 0) }
    made.push(n)
    return n
  }
  const ctx = {
    state: 'running',
    destination: node('destination'),
    resume: async () => {},
    createGain: () => node('gain'),
    createBiquadFilter: () => ({ ...node('biquad'), type: '', frequency: { value: 0 }, Q: { value: 0 }, gain: { value: 0 } }),
    createMediaElementSource: (el) => node('source:' + el.id),
  }
  // The module calls `new AudioContext()`, so the double has to be a constructor.
  function AudioContext() {
    return ctx
  }
  return { ctx, made, AudioContext }
}
const fake = fakeAudio()
const graph = load('../src/lib/audioGraph.ts', { AudioContext: fake.AudioContext })
assert.equal(graph.running(), true)
const el = { id: 'a' }
const first = graph.route(el)
assert.equal(first.kind, 'source:a', 'the element is routed once')
assert.equal(graph.route(el), first, 'routing the same element again hands back the same node')
assert.equal(graph.anyRouted(), true)
assert.equal(first.out.length, 1, 'a routed element has one wire')
assert.equal(first.out[0], graph.inputNode(), 'it goes to the permanent input, not the speakers')
const tail = graph.outputNode()
assert.notEqual(tail, graph.inputNode(), 'the chain has its own far end')
assert.deepEqual(Array.from(tail.out), [fake.ctx.destination], 'the far end is wired to the speakers')
assert.deepEqual(Array.from(graph.inputNode().out), [tail], 'with no chain the input is a straight wire')
const band = graph.context().createBiquadFilter()
graph.setChain([band])
assert.deepEqual(Array.from(graph.inputNode().out), [band], 'with a chain the input goes through it')
assert.deepEqual(Array.from(band.out), [tail], 'and the chain ends at the far end, before the speakers')
graph.setChain([])
assert.deepEqual(Array.from(graph.inputNode().out), [tail], 'an empty chain is a straight wire again')
assert.equal(band.out.length, 0, 'the old chain is let go')
assert.equal(graph.route({ id: 'b' }).kind, 'source:b', 'a second element routes too')
assert.equal(graph.sink(), '', 'no output device is picked to begin with')

console.log('Player tools: equalizer bands and presets, sleep timer time and tracks, shared graph wiring passed')
