// How good a file is, in words the listener recognises, from what its own header says rather than
// its extension (an .m4a holds either lossy AAC or lossless ALAC). The desktop app reads the header
// (local_music.rs) and the badge in a track row shows the result.

import { tr } from './i18n.svelte'

/** What is known about a track's sound, as the app reports it. */
export type Quality = { lossless?: boolean; bits?: number | null; rate?: number | null }

/** The short mark beside a title: `Hi-Res`, `Lossless`, or nothing for a lossy file. */
export function qualityBadge(q?: Quality): string {
  if (!q?.lossless) return ''
  // The usual CD bar: 16 bit at 44.1 or 48 kHz is lossless but not hi-res.
  const hiRes = (q.bits ?? 16) > 16 || (q.rate ?? 44_100) > 48_000
  return hiRes ? 'Hi-Res' : 'Lossless'
}

/** The tooltip: what the file actually is, e.g. `24 бит · 96 кГц`. */
export function qualityDetail(q?: Quality): string {
  if (!q?.lossless) return ''
  const parts: string[] = []
  if (q.bits) parts.push(tr('%s бит', String(q.bits)))
  if (q.rate) parts.push(tr('%s кГц', String(Math.round(q.rate / 100) / 10)))
  return parts.join(' · ')
}
