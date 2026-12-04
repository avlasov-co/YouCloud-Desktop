// Crossfade: the next track comes in while the last one goes out, instead of a gap.
//
// The decisions and the curve are here and pure — when a fade should start, and what each track's
// volume is at a given moment — so a test can drive a whole transition without a browser. The
// player (lib/state.svelte.ts) owns the two <audio> elements and calls this once a frame.
//
// The next track is already sitting ready in the player's prefetch (its `ahead` map), so a fade
// costs nothing extra to fetch; where nothing is ready, there is no fade and the queue behaves as it
// always did. Equal-power is the curve: a linear ramp on both sides dips in the middle, because two
// half-loud tracks are quieter than one full one — sqrt(x) and sqrt(1-x) keep the loudness level.

/** What the listener can pick, in seconds. 0 is off. */
export const SECONDS = [0, 3, 5, 8, 12]

const KEY = 'yc.crossfade'

export function load(): number {
  try {
    const raw = Number(localStorage.getItem(KEY))
    return SECONDS.includes(raw) ? raw : 0
  } catch {
    return 0
  }
}

export function save(seconds: number): void {
  try {
    if (seconds) localStorage.setItem(KEY, String(seconds))
    else localStorage.removeItem(KEY)
  } catch {
    // private window or blocked storage: the setting just isn't kept
  }
}

/** Equal-power: [0..1] in, loudness fraction out. */
export const curveIn = (t: number): number => Math.sqrt(Math.max(0, Math.min(1, t)))
export const curveOut = (t: number): number => Math.sqrt(Math.max(0, Math.min(1, 1 - t)))

/**
 * Whether a fade should begin: the track playing has [secondsLeft] of itself left, the fade is on,
 * and the next one is ready to be heard. A broadcast has no end to fade out of, and a track with no
 * known length has no end to measure against.
 */
export function shouldStart(seconds: number, secondsLeft: number, ready: boolean, live: boolean): boolean {
  if (!seconds || !ready || live) return false
  if (!Number.isFinite(secondsLeft) || secondsLeft <= 0) return false
  return secondsLeft <= seconds
}

/** Where a fade is: [t] is how far through it we are, 0 to 1. */
export type Fade = { t: number; out: number; in: number }

/** The two volumes at [elapsed] seconds into a [seconds]-long fade, as fractions of the player's volume. */
export function fadeAt(seconds: number, elapsed: number): Fade {
  const t = Math.max(0, Math.min(1, elapsed / Math.max(0.001, seconds)))
  return { t, out: curveOut(t), in: curveIn(t) }
}

/** The fade is over when it has run its length; the incoming track then owns the output. */
export const fadeDone = (fade: Fade): boolean => fade.t >= 1
