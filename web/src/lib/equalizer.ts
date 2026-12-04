// A ten-band graphic equalizer for what plays in this app.
//
// The bands are biquads in a row: a shelf at each end so the extremes reach the top and bottom
// octaves instead of rolling off, a peak in between with a Q that keeps neighbouring bands from
// fighting each other. The gains are dB, clamped to ±12: past that a graphic EQ stops being a tone
// control and starts being a distortion pedal.
//
// The pure part (bands, presets, clamp, which filters to build) is here on its own so a Node test
// can check it; the Web Audio side lives in lib/audioGraph.ts, shared with the wave's analyser, so
// the equalizer and the wave never build two contexts over one <audio>.
//
// One trade-off is worth stating: sound through the equalizer goes through the context's float
// path, so it is no longer the bit-exact copy the app can otherwise hand to the output. That is why
// nothing is routed until a band is actually moved — with every gain at 0 the graph stays a
// straight wire and the file reaches the speakers as it did before.

import { context, resume, running, setChain } from './audioGraph'

/** Center frequencies in Hz, low to high. The first is a shelf, the last a shelf, the rest peaks. */
export const BAND_HZ = [32, 64, 128, 256, 512, 1024, 2048, 4096, 8192, 16384] as const

export const BAND_COUNT = BAND_HZ.length

/** How far a band goes, in dB. */
export const MAX_DB = 12

/** A band's filter: what kind, at what frequency, how wide, and by how much. */
export type BandFilter = { type: BiquadFilterType; frequency: number; q: number; gain: number }

/** A Q of ~1.1 keeps a band's bell from overlapping its neighbour's too much. */
const PEAK_Q = 1.1

export const clampDb = (db: number): number => (Number.isFinite(db) ? Math.max(-MAX_DB, Math.min(MAX_DB, db)) : 0)

/** The filters for [gains], one per band, in order. Gains outside ±12 dB are pulled back in. */
export function filtersFor(gains: number[]): BandFilter[] {
  return BAND_HZ.map((hz, i) => {
    const gain = clampDb(gains[i] ?? 0)
    if (i === 0) return { type: 'lowshelf' as BiquadFilterType, frequency: hz, q: 0.707, gain }
    if (i === BAND_HZ.length - 1) return { type: 'highshelf' as BiquadFilterType, frequency: hz, q: 0.707, gain }
    return { type: 'peaking' as BiquadFilterType, frequency: hz, q: PEAK_Q, gain }
  })
}

/** Whether the equalizer does anything: all zeros is a straight wire, and stays one. */
export const isOn = (gains: number[]): boolean => gains.some((g) => clampDb(g) !== 0)

/** Name → gains, in band order. The names are for the picker; the gains are what plays. */
export const PRESETS: Record<string, number[]> = {
  flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  bass: [7, 6, 4, 1, 0, 0, 0, 0, 0, 0],
  vocal: [-3, -2, 0, 3, 5, 5, 3, 1, 0, -1],
  acoustic: [4, 3, 1, 0, -1, -1, 1, 3, 4, 3],
  electronic: [5, 4, -2, -1, -2, 2, 3, 4, 5, 5],
  rock: [5, 4, 1, -1, -2, 1, 3, 4, 4, 3],
  speech: [-6, -4, -1, 2, 5, 5, 4, 2, 0, -2],
}

const KEY = 'yc.eq'

/** The listener's own gains, as saved; anything unreadable is flat rather than broken. */
export function load(): number[] {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return [...PRESETS.flat]
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return [...PRESETS.flat]
    return BAND_HZ.map((_, i) => clampDb(Number(parsed[i])))
  } catch {
    return [...PRESETS.flat]
  }
}

export function save(gains: number[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(gains.map(clampDb)))
  } catch {
    // private window or blocked storage: the setting just isn't kept
  }
}

/**
 * Put [gains] into the graph. Off (all zeros) the chain is emptied and the sound goes straight to
 * the output; on, the biquads go in and the context is woken, because routed sound only plays
 * while it runs. Returns whether the sound now goes through the equalizer.
 */
export function apply(gains: number[]): boolean {
  if (!isOn(gains)) {
    setChain([])
    return false
  }
  const c = context()
  if (!c) return false
  const nodes = filtersFor(gains).map((f) => {
    const b = c.createBiquadFilter()
    b.type = f.type
    b.frequency.value = f.frequency
    b.Q.value = f.q
    b.gain.value = f.gain
    return b
  })
  setChain(nodes)
  resume()
  return running()
}
