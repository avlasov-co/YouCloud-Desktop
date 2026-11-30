// The services the pages list: the four everywhere, and Apple Music where the host has it (the
// desktop app). Known once the host has said hello, so kept as state the lists follow.

import { ALL_SERVICES, SERVICES } from './catalog'
import { appleMusicSupported, onExtension } from './extension'

const list = () => (appleMusicSupported() ? ALL_SERVICES : SERVICES)

export const shown = $state({ services: list() })

onExtension(() => {
  shown.services = list()
})
