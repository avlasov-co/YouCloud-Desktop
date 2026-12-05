// Named colour themes the listener can pick instead of the cover's own colour. Each is one seed
// colour, so the dark and light versions come free from the same Tonal Spot scheme the cover uses;
// the seeds are chosen to stay apart from one another on the app's matte glass, where a pale accent
// would vanish. «Обложка» keeps the old behaviour, «Своя» takes one colour the listener picked.

import { tr } from './i18n.svelte'
import { DEFAULT_SEED, schemeColors } from './theme'

/** Not a palette of its own: the page takes the playing track's cover colour. */
export const COVER = 'cover'
/** Not a palette of its own either: the listener's own colour, kept in [app.paletteCustom]. */
export const CUSTOM = 'custom'

export type Palette = { id: string; name: string; seed: string | null }

export const PALETTES: Palette[] = [
  { id: COVER, name: tr('Обложка'), seed: null },
  { id: 'warm', name: tr('Тёплая'), seed: DEFAULT_SEED },
  { id: 'cool', name: tr('Холодная'), seed: '#4a79a8' },
  { id: 'green', name: tr('Зелёная'), seed: '#3f8f5e' },
  { id: 'violet', name: tr('Фиолетовая'), seed: '#7a5aa8' },
  { id: 'ember', name: tr('Уголёк'), seed: '#c2543f' },
  { id: 'teal', name: tr('Бирюза'), seed: '#2f8f8a' },
  { id: 'night', name: tr('Ночь'), seed: '#5a5f6e' },
  { id: CUSTOM, name: tr('Своя'), seed: null },
]

export const paletteOf = (id: string): Palette => PALETTES.find((p) => p.id === id) ?? PALETTES[0]

/**
 * The seed the page gets: the palette's own, the listener's colour for «Своя», the cover's while
 * «Обложка» is picked (falling back to [base] when nothing plays), and [base] where the palette
 * is not to be used at all — in Masaki, whose glass colours the page. «Обложка» is not
 * forced: it colours the page there too.
 */
export function paletteSeed(id: string, custom: string, cover: string | null, base: string, forced: boolean): string {
  const palette = paletteOf(id)
  // The cover's colour is the page's own business even in Masaki, where a fixed palette would
  // fight the browser's glass.
  if (palette.id === COVER) return cover ?? base
  if (forced) return base
  if (palette.id === CUSTOM) return custom || DEFAULT_SEED
  return palette.seed ?? base
}

/** The colour a swatch shows for [id]: the palette's own primary, so the row reads as the app does. */
export function paletteSwatch(id: string, custom: string, dark: boolean): string {
  const seed = paletteSeed(id, custom, DEFAULT_SEED, DEFAULT_SEED, false)
  return schemeColors(seed, dark)['--primary']
}

/** What the picked palette does, under the row. */
export function paletteHint(id: string): string {
  const p = paletteOf(id)
  if (p.id === COVER) return tr('Сайт перекрашивается под трек, который играет')
  if (p.id === CUSTOM) return tr('Всё в одном цвете, который выбрал ты')
  return tr('Страница всегда в этой палитре, какой бы трек ни играл')
}
