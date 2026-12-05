// The services the pages list: the four everywhere, Tidal everywhere too (its sign-in is a plain
// OAuth link this page finishes itself), and Apple Music and the listener's own files where the
// host has them (the desktop app). Known once the host has said hello, so kept as state the lists
// follow. The listener reorders and hides them in Settings: a hidden service leaves the top bar and
// the library but keeps its sign-in, so it is one switch away from coming back. The arrangement
// lives in state, not read through on every look, so the pages redraw the moment it changes.

import { APPLE_MUSIC, LOCAL, SERVICES, TIDAL, type Service } from './catalog'
import { appleMusicSupported, desktopHost, localSupported, onExtension } from './extension'

const ORDER_KEY = 'yc.serviceOrder'
const HIDDEN_KEY = 'yc.serviceHidden'

function readIds(key: string): Service[] {
  try {
    const raw = localStorage.getItem(key)
    const value = raw == null ? [] : JSON.parse(raw)
    return Array.isArray(value) ? (value.filter((x) => typeof x === 'string') as Service[]) : []
  } catch {
    return []
  }
}

function keep(key: string, ids: Service[]) {
  try {
    localStorage.setItem(key, JSON.stringify(ids))
  } catch {
    // private window or blocked storage: the arrangement just isn't kept
  }
}

/** Every service the host has, before the listener's arrangement is applied. */
const available = () => [...SERVICES, ...(appleMusicSupported() ? [APPLE_MUSIC] : []), TIDAL, ...(localSupported() ? [LOCAL] : [])]

let order = $state<Service[]>(readIds(ORDER_KEY))
let hidden = $state<Service[]>(readIds(HIDDEN_KEY))

/** All the host's services in the listener's order, hidden ones included — what Settings lists. */
export function allServices() {
  const all = available()
  const placed = order
    .map((id) => all.find((s) => s.id === id))
    .filter((s): s is (typeof all)[number] => !!s)
  return [...placed, ...all.filter((s) => !placed.some((p) => p.id === s.id))]
}

/** The services the listener switched off. */
export const hiddenServices = (): Service[] => hidden

export const shown = $state<{ services: { id: Service; name: string; short: string }[]; desktop: boolean }>({
  services: [],
  desktop: desktopHost(),
})

$effect.root(() => {
  $effect(() => {
    const off = new Set(hidden)
    shown.services = allServices().filter((s) => !off.has(s.id))
  })
})

/** Move a service one place up or down; the order is kept for the whole browser. */
export function moveService(id: Service, delta: number) {
  const ids = allServices().map((s) => s.id)
  const at = ids.indexOf(id)
  const to = at + delta
  if (at < 0 || to < 0 || to >= ids.length) return
  const next = [...ids]
  const [one] = next.splice(at, 1)
  next.splice(to, 0, one)
  order = next
  keep(ORDER_KEY, order)
}

/** Show a service in the top bar and the library, or hide it without signing out of it. */
export function setServiceShown(id: Service, on: boolean) {
  hidden = on ? hidden.filter((x) => x !== id) : [...hidden.filter((x) => x !== id), id]
  keep(HIDDEN_KEY, hidden)
}

/** Whether the listener has arranged or hidden anything, so Settings can offer the reset. */
export const arrangementChanged = () => order.length > 0 || hidden.length > 0

/** Back to the services the host has, in their own order, all of them shown. */
export function resetServices() {
  order = []
  hidden = []
  keep(ORDER_KEY, order)
  keep(HIDDEN_KEY, hidden)
}

onExtension(() => {
  // The host named which services exist; anything it added since is still in the listener's order.
  shown.desktop = desktopHost()
  const all = available().map((s) => s.id)
  order = order.filter((id) => all.includes(id))
  hidden = hidden.filter((id) => all.includes(id))
})
