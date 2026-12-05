// The listener's own chronology: what was actually played, newest first. The services keep their
// own history; this one is ours, so it covers every of them at once and is what Last.fm scrobbles
// from. A track counts as played once it was heard for a while — a preload, a failed load, or the
// tail of a batch nobody listened to is not listening.
//
// The entries carry a small snapshot (title, artist, cover) rather than only the catalog id: the
// chronology must still read well after a restart, when the catalog is empty again.

export interface Played {
  id: string
  /** When the listen ended, in milliseconds since the epoch. */
  at: number
  /** How much of it was actually heard, in milliseconds. */
  playedMs: number
  service: string
  title: string
  artist: string
  cover?: string | null
  duration: number
  /** Set once Last.fm has taken it; unset entries are sent again later. */
  scrobbled?: boolean
}

/** The Android app keeps the same number of listens. */
export const LIMIT = 200

/** Shorter than this, it wasn't a listen: a skip, a dead link, a track that never started. */
export const MIN_LISTEN_MS = 30_000

/** A broadcast has no length to compare against; anything this long heard is a listen. */
const BROADCAST_MS = 60_000

export function isListen(playedMs: number, duration: number): boolean {
  if (!Number.isFinite(playedMs) || playedMs <= 0) return false
  if (!Number.isFinite(duration) || duration <= 0) return playedMs >= BROADCAST_MS
  // A short track played to the end is a listen even though it is under half a minute.
  return playedMs >= Math.min(MIN_LISTEN_MS, duration * 1000 * 0.5)
}

/** Well-formed entries only, newest first, no more than [limit] of them. */
export function readPlays(value: unknown, limit = LIMIT): Played[] {
  if (!Array.isArray(value)) return []
  const now = Date.now()
  const seen = new Set<string>()
  const out: Played[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue
    const p = entry as Partial<Played>
    if (typeof p.id !== 'string' || !p.id || typeof p.at !== 'number' || !Number.isFinite(p.at)) continue
    if (p.at > now || typeof p.playedMs !== 'number' || p.playedMs <= 0) continue
    if (typeof p.title !== 'string' || !p.title || typeof p.service !== 'string') continue
    if (seen.has(p.id)) continue
    seen.add(p.id)
    out.push({
      id: p.id,
      at: p.at,
      playedMs: Math.round(p.playedMs),
      service: p.service,
      title: p.title,
      artist: typeof p.artist === 'string' ? p.artist : '',
      cover: typeof p.cover === 'string' || p.cover === null ? p.cover : null,
      duration: typeof p.duration === "number" && Number.isFinite(p.duration) ? p.duration : 0,
      scrobbled: p.scrobbled === true ? true : undefined,
    })
    if (out.length >= limit) break
  }
  return out.sort((a, b) => b.at - a.at)
}

/** The chronology after a listen: the newest first, an older entry of the same track replaced. */
export function addPlay(list: Played[], entry: Played, limit = LIMIT): Played[] {
  return readPlays([entry, ...list.filter((p) => p.id !== entry.id)], limit)
}

/** The listens still waiting for Last.fm, oldest first — the way scrobbles are meant to be sent. */
export function unscrobbled(list: Played[]): Played[] {
  return list.filter((p) => !p.scrobbled).sort((a, b) => a.at - b.at)
}

/** The same list with [ids] marked as sent. */
export function markScrobbled(list: Played[], ids: string[]): Played[] {
  if (!ids.length) return list
  const done = new Set(ids)
  return list.map((p) => (done.has(p.id) ? { ...p, scrobbled: true } : p))
}

/** A stable label for the day a listen belongs to, in the listener's own timezone. */
export const dayKey = (at: number): string => new Date(at).toISOString().slice(0, 10)

export type Day = { key: string; at: number; plays: Played[] }

/** The listens grouped by day, today first. */
export function groupByDays(list: Played[]): Day[] {
  const days: Day[] = []
  for (const play of list) {
    const key = dayKey(play.at)
    const last = days[days.length - 1]
    if (last && last.key === key) last.plays.push(play)
    else days.push({ key, at: play.at, plays: [play] })
  }
  return days
}

/** «Сегодня», «Вчера», and the date for anything older — the way a chronology reads. */
export function dayTitle(key: string, now = new Date()): string {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const [y, m, d] = key.split('-').map(Number)
  const day = new Date(y, m - 1, d)
  const days = Math.round((today.getTime() - day.getTime()) / 86_400_000)
  if (days === 0) return 'today'
  if (days === 1) return 'yesterday'
  return key
}
