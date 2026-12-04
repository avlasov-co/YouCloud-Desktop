import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import { launchChromium } from './browser.mjs'

// Proves the equalizer moves the sound rather than only storing numbers: a real signal goes through
// the same filter chain the app builds (lib/equalizer.ts), rendered offline by a real browser's Web
// Audio, and the energy in a band has to answer to the band that was moved and leave the others
// alone. A unit test can check the numbers; only a real engine can check that they are filters.

const source = readFileSync(new URL('../src/lib/equalizer.ts', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
const eq = { exports: {} }
vm.runInNewContext(outputText, { exports: eq.exports, require: () => ({}), localStorage: { getItem: () => null, setItem() {}, removeItem() {} } })

const filters = eq.exports.filtersFor(new Array(eq.exports.BAND_COUNT).fill(0))
const browser = await launchChromium()
if (!browser) {
  console.log('Equalizer audio: skipped — no Chromium found (set CHROMIUM to a browser to run it)')
  process.exit(0)
}
try {
  const page = await browser.newPage()
  await page.goto('about:blank')
  const result = await page.evaluate(async (chain) => {
    const RATE = 44100
    const SECONDS = 3
    /** White noise: flat, so every band has energy to lose or gain. */
    const noise = (ctx) => {
      const buffer = ctx.createBuffer(1, RATE * SECONDS, RATE)
      const data = buffer.getChannelData(0)
      for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * 0.4
      return buffer
    }
    /** Render the noise through [gains] and return the samples. */
    const render = async (gains) => {
      const ctx = new OfflineAudioContext(1, RATE * SECONDS, RATE)
      const src = ctx.createBufferSource()
      src.buffer = noise(ctx)
      let tail = src
      for (let i = 0; i < chain.length; i++) {
        const b = ctx.createBiquadFilter()
        b.type = chain[i].type
        b.frequency.value = chain[i].frequency
        b.Q.value = chain[i].q
        b.gain.value = gains[i]
        tail.connect(b)
        tail = b
      }
      tail.connect(ctx.destination)
      src.start()
      return (await ctx.startRendering()).getChannelData(0)
    }
    /** Energy between [from] and [to] Hz, by a real band-pass over the rendered samples. */
    const band = async (samples, from, to) => {
      const ctx = new OfflineAudioContext(1, samples.length, RATE)
      const src = ctx.createBufferSource()
      src.buffer = ctx.createBuffer(1, samples.length, RATE)
      src.buffer.copyToChannel(samples, 0)
      const a = ctx.createBiquadFilter()
      a.type = 'bandpass'
      a.frequency.value = Math.sqrt(from * to)
      a.Q.value = Math.sqrt(from * to) / (to - from)
      const b = ctx.createBiquadFilter()
      b.type = 'bandpass'
      b.frequency.value = Math.sqrt(from * to)
      b.Q.value = Math.sqrt(from * to) / (to - from)
      src.connect(a)
      a.connect(b)
      b.connect(ctx.destination)
      src.start()
      const out = (await ctx.startRendering()).getChannelData(0)
      let sum = 0
      for (let i = 0; i < out.length; i++) sum += out[i] * out[i]
      return sum / out.length
    }
    const flat = new Array(chain.length).fill(0)
    const at = (i, db) => flat.map((v, j) => (j === i ? db : v))
    const measure = async (gains) => {
      const samples = await render(gains)
      return { low: await band(samples, 40, 100), mid: await band(samples, 800, 1400), high: await band(samples, 17000, 21000) }
    }
    return {
      flat: await measure(flat),
      lowUp: await measure(at(1, 12)),
      lowDown: await measure(at(1, -12)),
      midUp: await measure(at(5, 12)),
      highUp: await measure(at(9, 12)),
      highDown: await measure(at(9, -12)),
    }
  }, filters)

  const ratio = (a, b) => a / b
  assert.ok(ratio(result.lowUp.low, result.flat.low) > 2, `boosting the bass band lifts the bass (got ${ratio(result.lowUp.low, result.flat.low).toFixed(2)}x)`)
  assert.ok(ratio(result.lowDown.low, result.flat.low) < 0.6, `cutting the bass band drops the bass (got ${ratio(result.lowDown.low, result.flat.low).toFixed(2)}x)`)
  assert.ok(ratio(result.lowUp.mid, result.flat.mid) < 1.3 && ratio(result.lowUp.mid, result.flat.mid) > 0.7, 'the bass band leaves the mids alone')
  assert.ok(ratio(result.midUp.mid, result.flat.mid) > 2, `boosting a middle band lifts the mids (got ${ratio(result.midUp.mid, result.flat.mid).toFixed(2)}x)`)
  assert.ok(ratio(result.highUp.high, result.flat.high) > 2, `the top shelf lifts the top (got ${ratio(result.highUp.high, result.flat.high).toFixed(2)}x)`)
  assert.ok(ratio(result.highDown.high, result.flat.high) < 0.6, `the top shelf cuts the top (got ${ratio(result.highDown.high, result.flat.high).toFixed(2)}x)`)
  console.log('Equalizer audio: bass, mid and treble bands move their own band and leave the others alone')
} finally {
  await browser.close()
}
