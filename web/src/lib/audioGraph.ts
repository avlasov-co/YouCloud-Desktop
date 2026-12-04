// One Web Audio graph for the app's sound, so the equalizer and the wave's analyser share a path
// instead of each building a context of its own over the same <audio>.
//
// The shape is: <audio> -> source -> input -> [post chain] -> out -> destination. Two permanent
// nodes bracket the chain: every routed element connects to `input` once and is never touched
// again, so swapping the chain (the equalizer's bands coming and going) rewires two wires and never
// revisits the elements. The analysers tap `out`, which is *after* the chain, so the wave moves with
// what the listener actually hears rather than with the file. With an empty chain `input` goes
// straight to `out`: a straight wire, and an app with the equalizer off sounds exactly as it did
// before this module.
//
// Routing an element through Web Audio takes its sound away from the browser's own output and gives
// it to the context: if the context is suspended, the listener hears nothing. So nothing here routes
// until the context runs, and the caller keeps its own fallback (lib/hearing.ts falls back to a
// capture, which is only ever refused rather than silencing the music).

/** What a routed element's sound goes through before the speakers. Empty is a straight wire. */
let ctx: AudioContext | null = null
/** Every routed element connects here, once, and never again: the chain is rewired around it. */
let input: GainNode | null = null
/** The chain's far end, and where the analysers listen: always wired to the speakers. */
let out: GainNode | null = null
let chain: AudioNode[] = []
/** Elements already routed: routing the same element twice throws. A WeakMap cannot be counted,
 *  so how many are routed is kept beside it. */
const routed = new WeakMap<HTMLAudioElement, MediaElementAudioSourceNode>()
let routedCount = 0
/** The device id the routed sound is sent to, when the listener picked one. */
let sinkId = ''

/** The context, made on first use. Null where the browser has no Web Audio at all. */
export function context(): AudioContext | null {
  if (typeof AudioContext === 'undefined') return null
  if (!ctx) {
    ctx = new AudioContext()
    input = ctx.createGain()
    out = ctx.createGain()
    out.connect(ctx.destination)
    input.connect(out)
  }
  return ctx
}

/** Whether the context is running: only then may an element be routed through it. */
export function running(): boolean {
  return context()?.state === 'running'
}

/** Start a context the browser made wait for a gesture. Safe to call often. */
export function resume(): void {
  const c = context()
  if (c && c.state !== 'running') void c.resume().catch(() => {})
}

/**
 * Put the post chain in the graph: `input` runs through [nodes] to the speakers, or straight to them
 * when [nodes] is empty. Called again, the previous chain is let go. The chain is wired end to end
 * here, so callers hand over a list of unconnected filters.
 */
export function setChain(nodes: AudioNode[]): void {
  const c = context()
  if (!c || !input) return
  for (const node of chain) node.disconnect()
  input.disconnect()
  chain = nodes
  for (let i = 0; i + 1 < chain.length; i++) chain[i].connect(chain[i + 1])
  if (chain.length) {
    input.connect(chain[0])
    chain[chain.length - 1].connect(out!)
  } else {
    input.connect(out!)
  }
}

/** Where a routed element connects. */
export function inputNode(): GainNode | null {
  context()
  return input
}

/** Where the chain ends: what an analyser should listen to, so it hears the equalized sound. */
export function outputNode(): GainNode | null {
  context()
  return out
}

/** Route [el] through the graph, once. Null when the browser refuses or Web Audio is missing. */
export function route(el: HTMLAudioElement): MediaElementAudioSourceNode | null {
  const made = routed.get(el)
  if (made) return made
  const c = context()
  if (!c || !input || c.state !== 'running') return null
  try {
    const node = c.createMediaElementSource(el)
    node.connect(input)
    routed.set(el, node)
    routedCount++
    if (sinkId) void toSink(sinkId)
    return node
  } catch {
    return null
  }
}

/** Whether [el] already plays through the graph. */
export const isRouted = (el: HTMLAudioElement): boolean => routed.has(el)

/** Anything routed at all: a context with routed elements must not be suspended. */
export function anyRouted(): boolean {
  return routedCount > 0
}

/**
 * Send the routed sound to one output device (`setSinkId`). False where the browser cannot switch,
 * which is most browsers on macOS — there the OS decides, and the app says so rather than pretending.
 */
export async function toSink(id: string): Promise<boolean> {
  sinkId = id
  const c = context()
  if (!c) return false
  const withSink = c as AudioContext & { setSinkId?: (id: string) => Promise<void> }
  if (!withSink.setSinkId) return false
  try {
    await withSink.setSinkId(id)
    return true
  } catch {
    return false
  }
}

export const sink = (): string => sinkId

/** Output devices the listener could pick. Empty where the browser will not say. */
export async function devices(): Promise<{ id: string; label: string }[]> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return []
  try {
    const list = await navigator.mediaDevices.enumerateDevices()
    return list
      .filter((d) => d.kind === 'audiooutput')
      .map((d) => ({ id: d.deviceId, label: d.label || d.deviceId }))
  } catch {
    return []
  }
}
