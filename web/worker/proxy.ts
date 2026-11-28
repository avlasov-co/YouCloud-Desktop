// The proxy behind `/x/<host>/<path>?<query>`: goes to `https://<host>/<path>` with the headers
// each service wants. Browsers can't read SoundCloud's, Yandex's or YouTube's APIs from another
// origin (CORS), and can't set the headers those APIs expect (User-Agent, Cookie, Origin), so the
// site asks here instead. Nothing is stored: tokens only pass through, and every decision about
// what to ask stays in the site's own code.
//
// Only the services' own hosts are reachable (services.json), so this can't be used as an open
// proxy. The same policy drives the desktop app's Rust relay; both run proxy-cases.json.

import services from './services.json'

type Profile = { ua?: string; origin?: string; referer?: string }

const SERVICES = services.services as { suffixes: string[]; profile: Profile }[]
/** Headers the site may send through as they are. */
const PASS = services.pass
/** Headers a page can't set itself, sent as x-yc-*: the proxy puts them back. */
const FORBIDDEN = services.forbidden as Record<string, string>
/** Response headers that would tie the answer to the service's site rather than ours. */
const DROP = services.drop

export const PREFIX = '/x/'

const matches = (host: string, suffixes: string[]) => suffixes.some((s) => host === s || host.endsWith('.' + s))

export function profileOf(host: string): Profile | null {
  for (const service of SERVICES) if (matches(host, service.suffixes)) return service.profile
  return null
}

export type ProxyOptions = {
  fetcher?: typeof fetch
  /** Where SoundCloud goes when it can't be reached at all (a blocked region): the public Worker's `/x/`. */
  fallbackBase?: string
  /** The path the proxy is served under, and what rewritten addresses start with. */
  prefix?: string
}

function fail(status: number, message: string): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

const isPlaylist = (response: Response, path: string) =>
  /mpegurl/i.test(response.headers.get('content-type') ?? '') || path.endsWith('.m3u8')

/** [response] with its body text changed: length and encoding no longer hold. */
function withText(response: Response, headers: Headers, text: string): Response {
  headers.delete('content-length')
  headers.delete('content-encoding')
  return new Response(text, { status: response.status, statusText: response.statusText, headers })
}

export async function proxy(request: Request, url: URL, options: ProxyOptions = {}): Promise<Response> {
  const { fetcher = fetch, fallbackBase, prefix = PREFIX } = options
  // Only the site itself: a page elsewhere sending its visitors' browsers here is turned away.
  const origin = request.headers.get('origin')
  if (origin && origin !== url.origin) return fail(403, 'foreign origin')

  const rest = url.pathname.slice(prefix.length)
  const slash = rest.indexOf('/')
  const host = (slash < 0 ? rest : rest.slice(0, slash)).toLowerCase()
  const path = slash < 0 ? '/' : rest.slice(slash)
  if (!/^[a-z0-9.-]+$/.test(host)) return fail(400, 'bad host')

  const profile = profileOf(host)
  if (!profile) return fail(403, `host not allowed: ${host}`)

  const headers = new Headers()
  if (profile.ua) headers.set('user-agent', profile.ua)
  if (profile.origin) headers.set('origin', profile.origin)
  if (profile.referer) headers.set('referer', profile.referer)
  for (const name of PASS) {
    const value = request.headers.get(name)
    if (value) headers.set(name, value)
  }
  for (const [from, to] of Object.entries(FORBIDDEN)) {
    const value = request.headers.get(from)
    if (value === '-') headers.delete(to)
    else if (value) headers.set(to, value)
  }

  const canFallBack = !!fallbackBase && matches(host, services.soundcloudSuffixes)
  const hasBody = request.method !== 'GET' && request.method !== 'HEAD'
  // A fallback sends the body a second time, so it is read once up front; otherwise it streams.
  const body = hasBody ? (canFallBack ? await request.arrayBuffer() : request.body) : undefined

  const target = `https://${host}${path}${url.search}`
  let upstream: Response
  try {
    upstream = await fetcher(target, { method: request.method, headers, body, redirect: 'manual' })
  } catch (e) {
    if (!canFallBack) return fail(502, `upstream unreachable: ${(e as Error).message}`)
    return fallBack(request, fallbackBase!, `${host}${path}${url.search}`, body, fetcher, prefix)
  }

  const out = new Headers(upstream.headers)
  for (const name of DROP) out.delete(name)
  // A redirect between the services' own hosts stays behind the proxy; anywhere else is refused.
  const location = upstream.headers.get('location')
  if (location) {
    const next = new URL(location, target)
    if (next.protocol === 'https:' && profileOf(next.hostname)) out.set('location', `${prefix}${next.host}${next.pathname}${next.search}`)
    else out.delete('location')
  }
  out.set('x-yc-upstream', String(upstream.status))
  // A playlist (HLS) names its pieces by the CDN's own addresses, and a browser that plays HLS
  // itself fetches them straight from there — blocked, where the site came here for that reason.
  // So they are named behind the proxy too.
  if (upstream.ok && isPlaylist(upstream, path)) {
    const playlist = (await upstream.text()).replace(/https:\/\/([a-z0-9.-]+)(\/[^\s"#]*)/gi, (whole, to: string, tail: string) =>
      profileOf(to.toLowerCase()) ? `${prefix}${to.toLowerCase()}${tail}` : whole,
    )
    return withText(upstream, out, playlist)
  }
  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: out })
}

/** The same request through the public Worker, which answers in its own `/x/` terms. */
async function fallBack(
  request: Request,
  base: string,
  hostPath: string,
  body: BodyInit | null | undefined,
  fetcher: typeof fetch,
  prefix: string,
): Promise<Response> {
  const headers = new Headers(request.headers)
  headers.delete('origin')
  headers.delete('host')
  let answer: Response
  try {
    answer = await fetcher(`${base}${hostPath}`, { method: request.method, headers, body, redirect: 'manual' })
  } catch (e) {
    return fail(502, `upstream and fallback unreachable: ${(e as Error).message}`)
  }
  if (prefix === PREFIX) return answer
  const out = new Headers(answer.headers)
  const location = out.get('location')
  if (location?.startsWith(PREFIX)) out.set('location', prefix + location.slice(PREFIX.length))
  if (answer.ok && isPlaylist(answer, hostPath.split('?')[0])) {
    const text = (await answer.text()).replace(/^\/x\//gm, prefix)
    return withText(answer, out, text)
  }
  return new Response(answer.body, { status: answer.status, statusText: answer.statusText, headers: out })
}
