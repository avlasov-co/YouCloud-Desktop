// Spicetify extensions, run by this app. The Rust side (desktop/src-tauri/src/extensions.rs) owns
// the folder and the marketplace; this module asks for what is enabled and runs it.
//
// An extension is third-party code from anywhere on GitHub, run with this app's privileges, so two
// rules hold here: nothing is fetched or run until the listener asked for that extension by name,
// and an extension that fails is reported rather than swallowed — a queue of silently dead
// extensions is worse than one honest line in Settings.
//
// The runtime is `web/src/lib/spicetify.ts`, which is a real subset of Spicetify's API and an
// honest absence for the rest. An extension that reaches for Spotify's own interface is detected
// here and named, because that is the one failure an extension cannot report for itself.

import { desktopHost, extensionCall } from './extension'
import { tr } from './i18n.svelte'
import { Spicetify, startSpicetifyWatch } from './spicetify'

export type ExtensionItem = {
  folder: string
  name: string
  description: string
  main?: string | null
  usercss?: string | null
  tags?: string[] | string | null
  enabled: boolean
  problem?: string | null
  mainSource?: string | null
  cssSource?: string | null
}

/** What ran, and what could not: Settings shows both. */
const ran = new Map<string, string>()
const broken = new Map<string, string>()

const KEY_OFF = 'yc.ext.off'

/** The listener's own switch, kept here so a reload does not re-run what they turned off. */
function switchedOff(folder: string): boolean {
  const raw = localStorage.getItem(KEY_OFF) ?? ''
  return raw.split(',').includes(folder)
}

function rememberOff(folder: string, off: boolean) {
  const list = new Set((localStorage.getItem(KEY_OFF) ?? '').split(',').filter(Boolean))
  if (off) list.add(folder)
  else list.delete(folder)
  localStorage.setItem(KEY_OFF, [...list].join(','))
}

export function list(): Promise<{ items: ExtensionItem[]; dir?: string } | null> {
  if (!desktopHost()) return Promise.resolve(null)
  return extensionCall<{ items: ExtensionItem[]; dir?: string }>('sp-ext-list', 10_000).catch(() => null)
}

/**
 * The enabled extensions with their sources inline. Separate from `list` because the card only
 * needs the inventory, while running them needs every file: the sources come from the app rather
 * than a URL so nothing has to be served from a path the listener could shape.
 */
export function enabled(): Promise<ExtensionItem[] | null> {
  if (!desktopHost()) return Promise.resolve(null)
  return extensionCall<ExtensionItem[]>('sp-ext-enabled', 15_000).catch(() => null)
}

export function browse(query: string, page = 1): Promise<{ items: unknown[]; total: number } | null> {
  if (!desktopHost()) return Promise.resolve(null)
  return extensionCall<{ items: unknown[]; total: number }>('sp-ext-browse', 30_000, { query, page }).catch(() => null)
}

export function install(repo: string, branch?: string): Promise<{ folder: string } | null> {
  if (!desktopHost()) return Promise.resolve(null)
  return extensionCall<{ folder: string }>('sp-ext-install', 60_000, { repo, branch }).catch(() => null)
}

export function setEnabled(folder: string, on: boolean) {
  rememberOff(folder, !on)
  return extensionCall('sp-ext-toggle', 10_000, { folder, enabled: on }).catch(() => null)
}

export function remove(folder: string) {
  return extensionCall('sp-ext-remove', 10_000, { folder }).catch(() => null)
}

/**
 * The tells that an extension is written against Spotify's own interface rather than the parts of
 * Spicetify that have an equivalent here. Checked in the source because the extension will not tell
 * us: it only fails, usually by drawing nothing at all.
 */
const SPOTIFY_ONLY = [
  /Spicetify\.(React|Panel|ContextMenu|Apps|ColorRes|getCustomColor|Theme|CSS|Keyboard|History|Menu|Notification|Tooltip|Icon)/,
  /Spicetify\.(Platform\.(React|History|Keyboard|Menu|Notification|Panel|ContextMenu|Modal)|addReactComponent|registerCallback)/,
  /document\.querySelector(?:All)?\(\s*['"`]\.?(main|now-playing-bar|SiderBar|Root|main-topbar|view-)/,
]

function needsSpotify(source: string): string | null {
  const found = SPOTIFY_ONLY.map((re) => re.exec(source)?.[0]).filter(Boolean)
  return found.length ? found[0] ?? null : null
}

let installed = false

/**
 * Spicetify itself. An extension written for Spotify reads it as a global, not as a parameter, so
 * it goes on `globalThis` before the first one runs; without that, every extension ever published
 * would fail on its first line here.
 */
function expose() {
  if (installed) return
  installed = true
  ;(globalThis as { Spicetify?: unknown }).Spicetify = Spicetify
}

/** One extension: its stylesheet, then its script. Throws with the reason it could not run. */
function run(item: ExtensionItem) {
  expose()
  if (item.cssSource) {
    const style = document.createElement('style')
    style.dataset.ycExt = item.folder
    style.textContent = item.cssSource
    document.head.appendChild(style)
  }
  if (!item.mainSource) return
  const needs = needsSpotify(item.mainSource)
  if (needs) throw new Error(tr('нужен интерфейс Spotify (%s)', needs))
  // A function wrapper, not eval in scope: the extension's `var` and `this` stay its own, and it
  // cannot reach anything this module holds. Strict mode, so a stray implicit global is an error.
  const factory = new Function(`'use strict';\n${item.mainSource}\n//# sourceURL=youcloud-extension:${encodeURIComponent(item.folder)}`)
  factory()
}

export type Results = { ran: Map<string, string>; broken: Map<string, string> }

let settled: Promise<Results> = Promise.resolve({ ran, broken })
let started = false

/**
 * Everything the listener has switched on, in folder order. Called once at startup and again
 * whenever Settings changes the set; a stylesheet is dropped first so a reload does not stack them.
 */
export async function load(): Promise<Results> {
  started = true
  settled = loadNow()
  return settled
}

/**
 * For anything that mounts after startup: wait for the extensions, and start them if nobody has
 * yet. Without the second half a card that mounts a moment early would wait on nothing and report
 * every extension as neither loaded nor broken.
 */
export async function ensureLoaded(): Promise<void> {
  if (!started) void load()
  await settled
}

async function loadNow(): Promise<Results> {
  ran.clear()
  broken.clear()
  // The inventory says what is there and what is wrong with it; the sources come separately, for
  // the ones worth running. Both are asked for at once, and either may answer alone.
  const [got, runnable] = await Promise.all([list(), enabled()])
  if (!got && !runnable) return { ran, broken }
  startSpicetifyWatch()
  for (const style of [...document.head.querySelectorAll('style[data-yc-ext]')]) style.remove()

  const sources = new Map((runnable ?? []).map((item) => [item.folder, item]))
  for (const item of got?.items ?? []) {
    if (!item.enabled || switchedOff(item.folder)) continue
    if (item.problem) {
      broken.set(item.folder, item.problem)
      continue
    }
    try {
      run({ ...item, ...(sources.get(item.folder) ?? {}) })
      ran.set(item.folder, item.name)
    } catch (e) {
      broken.set(item.folder, e instanceof Error ? e.message : String(e))
    }
  }
  return { ran, broken }
}

/**
 * What ran and what could not, for Settings. A card that reads this the moment it mounts would see
 * nothing at all — the extensions are still being asked — so it waits for [settled] first.
 */
export const results = () => ({ ran: new Map(ran), broken: new Map(broken) })


