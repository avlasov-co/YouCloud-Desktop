// The services the pages list: the four everywhere, Tidal everywhere too (its sign-in is a plain
// OAuth link this page finishes itself), and Apple Music and the listener's own files where the
// host has them (the desktop app). Known once the host has said hello, so kept as state the lists follow.

import { APPLE_MUSIC, LOCAL, SERVICES, TIDAL } from './catalog'
import { appleMusicSupported, desktopHost, localSupported, onExtension } from './extension'

const list = () => [...SERVICES, ...(appleMusicSupported() ? [APPLE_MUSIC] : []), TIDAL, ...(localSupported() ? [LOCAL] : [])]

export const shown = $state({ services: list(), desktop: desktopHost() })

onExtension(() => {
  shown.services = list()
  shown.desktop = desktopHost()
})
