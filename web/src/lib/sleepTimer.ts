// A sleep timer: pause after a while, or at the end of a number of tracks.
//
// The counting is here and pure — [tick] and [trackFinished] take the clock and return what should
// happen — so a test can drive a whole evening of it without waiting. The caller owns the timer and
// the pause, because pausing is the player's business (lib/state.svelte.ts), not this module's.
//
// Two kinds, because listeners mean two different things by "fall asleep to music": a fixed time,
// which is honest about the clock and keeps running whether or not anything plays, and a number of
// tracks, which is what it feels like when you mean "stop after this album".

const KEY = 'yc.sleep'

export type SleepMode = 'off' | 'time' | 'tracks'

export type SleepState = {
  mode: SleepMode
  /** When the timer was started, from the clock it was given. */
  startedAt: number
  /** For 'time': how long it runs, in seconds. For 'tracks': how many are left to play. */
  amount: number
  /** Tracks played since it was set, for 'tracks'. */
  played: number
}

export const OFF: SleepState = { mode: 'off', startedAt: 0, amount: 0, played: 0 }

/** What the listener asked for, in minutes — the picker's own units. */
export const MINUTES = [15, 30, 45, 60, 90]
export const TRACK_COUNTS = [3, 5, 10]

const valid = (v: unknown): SleepState | null => {
  if (!v || typeof v !== 'object') return null
  const s = v as Partial<SleepState>
  if (s.mode !== 'time' && s.mode !== 'tracks') return null
  if (typeof s.amount !== 'number' || !(s.amount > 0)) return null
  return { mode: s.mode, startedAt: Number(s.startedAt) || 0, amount: s.amount, played: Number(s.played) || 0 }
}

/** A timer kept across a reload: a listener who set an hour and reopened the app is still owed one. */
export function load(): SleepState {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return OFF
    return valid(JSON.parse(raw)) ?? OFF
  } catch {
    return OFF
  }
}

export function save(state: SleepState): void {
  try {
    if (state.mode === 'off') localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, JSON.stringify(state))
  } catch {
    // private window or blocked storage: the setting just isn't kept
  }
}

export function startMinutes(minutes: number, now: number): SleepState {
  return { mode: 'time', startedAt: now, amount: Math.max(1, Math.round(minutes)) * 60, played: 0 }
}

export function startTracks(count: number): SleepState {
  return { mode: 'tracks', startedAt: 0, amount: Math.max(1, Math.round(count)), played: 0 }
}

/** Seconds left before it fires, or null when there is no time timer. Never negative. */
export function remaining(state: SleepState, now: number): number | null {
  if (state.mode !== 'time') return null
  return Math.max(0, state.amount - (now - state.startedAt) / 1000)
}

/** Tracks left before it fires, or null when there is no track timer. */
export function tracksLeft(state: SleepState): number | null {
  return state.mode === 'tracks' ? Math.max(0, state.amount - state.played) : null
}

/**
 * Called on a beat: returns true when the music should stop now. A timer that ran out while the app
 * was closed fires the moment it is asked about, which is the honest reading of "an hour".
 */
export function tick(state: SleepState, now: number): boolean {
  const left = remaining(state, now)
  return left !== null && left <= 0
}

/** A track ended: returns the new state and whether that was the last one. */
export function trackFinished(state: SleepState): { state: SleepState; stop: boolean } {
  if (state.mode !== 'tracks') return { state, stop: false }
  const played = state.played + 1
  const next = { ...state, played }
  return { state: next, stop: played >= state.amount }
}

/** `12:34` / `1:02:03`, for the label. */
export function format(seconds: number): string {
  const s = Math.max(0, Math.round(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`
}
