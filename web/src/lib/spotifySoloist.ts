import { extensionCall } from './extension'
import { tr } from './i18n.svelte'

const PORT_KEY = 'yc.desktop.soloist.port'
const MANAGED_KEY = 'yc.desktop.soloist.managed'
const OWNERSHIP_KEY = 'yc.desktop.soloist.playback'
const POLL_MS = 850

type Command = 'play' | 'resume' | 'pause' | 'next' | 'previous' | 'seek' | 'volume'

export type SoloistState = {
  logged_in?: boolean
  status: 'idle' | 'playing' | 'paused' | 'buffering'
  is_active: boolean
  item?: {
    uri?: string
    entity_type?: string
    decorations?: {
      identity?: { name?: string }
      creators?: { entity?: { decorations?: { identity?: { name?: string } } } }[]
      visual_identity?: { cover?: { url?: string }[] }
      playback?: { duration_ms?: number }
    }
  }
  position?: { position_ms?: number; timestamp_ms?: number; speed?: number }
  available_actions?: Record<string, unknown>
}

export function soloistPort(): string {
  return localStorage.getItem(PORT_KEY) ?? ''
}

export function soloistConfigured(): boolean {
  return !!soloistPort() || localStorage.getItem(MANAGED_KEY) === '1'
}

export function forgetSoloistOutput() {
  localStorage.removeItem(PORT_KEY)
  localStorage.removeItem(MANAGED_KEY)
}

export async function connectSoloist(port: string): Promise<SoloistState> {
  const state = await soloistState(port || await managedPort())
  if (port) {
    localStorage.setItem(PORT_KEY, port)
    localStorage.removeItem(MANAGED_KEY)
  } else {
    rememberManagedOutput()
  }
  return state
}

function rememberManagedOutput() {
  localStorage.setItem(MANAGED_KEY, '1')
  localStorage.removeItem(PORT_KEY)
}

function managedPort(key?: string): Promise<string> {
  return extensionCall('soloist', 18_000, key === undefined ? { op: 'connect' } : { op: 'setup', key })
}

export async function setupSoloist(key: string) {
  await managedPort(key)
  rememberManagedOutput()
}

export async function playbackPort(): Promise<string> {
  if (!soloistConfigured()) throw new Error(tr('Вывод звука Spotify не настроен'))
  const port = soloistPort() || await managedPort()
  await soloistState(port)
  return port
}

function readState(port: string): Promise<SoloistState> {
  return extensionCall('soloist', 4_000, { port, op: 'state' })
}

export async function soloistState(port: string): Promise<SoloistState> {
  const state = await readState(port)
  if (state.logged_in === false) throw new Error(tr('Подключи устройство в официальном приложении Spotify'))
  return state
}

export const soloistPlaying = (state: SoloistState) => state.is_active && (state.status === 'playing' || state.status === 'buffering')

export function soloistPosition(state: SoloistState, duration: number, now = Date.now()): number | undefined {
  const { position_ms, timestamp_ms, speed } = state.position ?? {}
  if (typeof position_ms !== 'number' || !Number.isFinite(position_ms) || position_ms < 0) return undefined
  const elapsed = state.status === 'playing' && typeof timestamp_ms === 'number' && Number.isFinite(timestamp_ms) && typeof speed === 'number' && Number.isFinite(speed)
    ? Math.max(0, now - timestamp_ms) * Math.max(0, speed)
    : 0
  return Math.min((position_ms + elapsed) / 1000, duration > 0 ? duration : Infinity)
}

type Ownership = { port: string; pending: string | null }

class CommandRejected extends Error {}

const retryDelay = () => new Promise((resolve) => setTimeout(resolve, 200))

/** Spotify acknowledges dispatch before playback changes. Only snapshots update the player. */
export class SpotifySession {
  private queue = Promise.resolve()
  private timer: ReturnType<typeof setTimeout> | undefined
  private stopped = false
  private closing: Promise<void> | null = null
  private ownership: Ownership | null = null
  private pollFailed = false

  get ownsPlayback(): boolean {
    return this.ownership !== null
  }

  constructor(
    readonly port: string,
    private readonly update: (state: SoloistState) => void,
    private readonly failed: (error: unknown) => void,
  ) {}

  static recover(): SpotifySession | null {
    const raw = localStorage.getItem(OWNERSHIP_KEY)
    if (!raw) return null
    try {
      const claim = JSON.parse(raw) as Ownership
      if (typeof claim?.port !== 'string' || !/^\d{1,5}$/.test(claim.port) || (claim.pending !== null && typeof claim.pending !== 'string')) return null
      const session = new SpotifySession(claim.port, () => {}, () => {})
      session.ownership = claim
      return session
    } catch {
      return null
    }
  }

  async start(uri: string) {
    await this.command('play', { uri })
    if (!this.stopped) void this.poll()
  }

  command(op: Command, fields: { uri?: string; value?: string } = {}): Promise<void> {
    if (this.stopped) return Promise.resolve()
    const operation = this.queue.then(async () => {
      if (this.stopped) return
      const previous = this.ownership
      if (op === 'play' || op === 'resume') this.claim({ port: this.port, pending: fields.uri ?? '' })
      try {
        await this.send(op, fields)
      } catch (error) {
        if (error instanceof CommandRejected && (op === 'play' || op === 'resume')) this.claim(previous)
        throw error
      }
    })
    this.queue = operation.catch(() => {})
    return operation
  }

  private async send(op: Command, fields: { uri?: string; value?: string } = {}) {
    const result = await extensionCall<true | { message: string; mayHaveDispatched: boolean }>('soloist', 4_000, { port: this.port, op, ...fields })
    if (result !== true) throw result.mayHaveDispatched ? new Error(result.message) : new CommandRejected(result.message)
  }

  private claim(value: Ownership | null) {
    if (value) localStorage.setItem(OWNERSHIP_KEY, JSON.stringify(value))
    else localStorage.removeItem(OWNERSHIP_KEY)
    this.ownership = value
  }

  private confirmStart(state: SoloistState) {
    const claim = this.ownership
    if (!claim || claim.pending === null) return
    if (state.logged_in === false || (state.is_active && state.status === 'playing' && (!claim.pending || state.item?.uri === claim.pending))) {
      this.claim({ ...claim, pending: null })
    }
  }

  private async poll() {
    try {
      const state = await soloistState(this.port)
      if (this.stopped) return
      this.pollFailed = false
      this.confirmStart(state)
      this.update(state)
    } catch (error) {
      if (!this.stopped && !this.pollFailed) this.failed(error)
      this.pollFailed = true
    }
    if (!this.stopped) this.timer = setTimeout(() => void this.poll(), this.pollFailed ? 2_500 : POLL_MS)
  }

  /** The listener stopped the separate process after its control port became unreachable. */
  abandonStopped() {
    this.stopped = true
    clearTimeout(this.timer)
    this.claim(null)
  }

  stop(): Promise<void> {
    this.stopped = true
    clearTimeout(this.timer)
    this.closing ??= this.queue.then(async () => {
      if (!this.ownership) return
      for (let attempt = 0; attempt < 8; attempt++) {
        const state = await readState(this.port)
        this.confirmStart(state)
        if (this.ownership.pending === null) {
          if (!soloistPlaying(state)) {
            this.claim(null)
            return
          }
          await this.send('pause')
        }
        await retryDelay()
      }
      throw new Error(tr('Spotify ещё играет. Приостанови его перед сменой источника'))
    }).catch((error) => {
      this.closing = null
      throw error
    })
    return this.closing
  }
}
