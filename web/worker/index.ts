// YouCloud's Worker: serves the site and passes the site's requests on to the music services
// (`/x/<host>/<path>`, see proxy.ts). Nothing is stored here.

import { PREFIX, proxy } from './proxy'

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname.startsWith(PREFIX)) return proxy(request, url)
    if (url.pathname === '/x') return new Response(JSON.stringify({ error: 'no host' }), { status: 400, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } })
    return env.ASSETS.fetch(request)
  },
} satisfies ExportedHandler<Env>

interface Env {
  ASSETS: Fetcher
}
