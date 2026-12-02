// In the app's own windows on a service's site (sign-in, renewal): notes the token that site's
// page sends its API, where the Electron/extension builds read it off the request headers —
// Tauri can't see the webview's requests. Rust reads window.__ycCaptured (src-tauri/src/logins.rs).
// window.__ycCapture (set just before this) says which addresses count: { sc: [...], sp: [...], am: [...] }.
;(() => {
  const cfg = window.__ycCapture
  if (!cfg || window.__ycCaptured) return
  const got = (window.__ycCaptured = {})
  const matches = (list, url) => list.some((p) => url.startsWith(p))
  const spotifyPage = location.origin === 'https://open.spotify.com'
  const spotifySessionResponse = (rawUrl) => {
    if (!spotifyPage || !rawUrl) return null
    const url = new URL(rawUrl, location.href)
    if (url.origin === location.origin && url.pathname === '/api/token') return 'account'
    if (url.origin === 'https://clienttoken.spotify.com' && url.pathname === '/v1/clienttoken') return 'client'
    return null
  }
  const noteSpotifySession = (kind, body) => {
    if (kind === 'account' && body?.isAnonymous === false && typeof body.accessToken === 'string' && body.accessToken) {
      got.spAuth = body.accessToken
    } else if (kind === 'client' && typeof body?.granted_token?.token === 'string' && body.granted_token.token) {
      got.spClient = body.granted_token.token
    }
  }
  const note = (url, name, value) => {
    let abs
    try {
      abs = new URL(String(url), location.href).href
    } catch {
      return
    }
    name = String(name).toLowerCase()
    value = String(value)
    if (matches(cfg.sc, abs) && name === 'authorization' && /^OAuth \S+$/.test(value)) got.scAuth = value.slice(6)
    if (matches(cfg.am || [], abs) && name === 'authorization' && /^Bearer \S+$/.test(value)) got.amAuth = value.slice(7)
    if (matches(cfg.sp, abs)) {
      if (name === 'authorization' && /^Bearer \S+$/.test(value)) got.spAuth = value.slice(7)
      else if (name === 'client-token' && value) got.spClient = value
    }
  }
  const each = (headers, f) => {
    if (!headers) return
    if (headers instanceof Headers) headers.forEach((v, k) => f(k, v))
    else if (Array.isArray(headers)) headers.forEach(([k, v]) => f(k, v))
    else Object.entries(headers).forEach(([k, v]) => f(k, v))
  }
  const fetch0 = window.fetch
  window.fetch = function (input, init) {
    try {
      const url = input instanceof Request ? input.url : input
      if (input instanceof Request) each(input.headers, (k, v) => note(url, k, v))
      each(init && init.headers, (k, v) => note(url, k, v))
    } catch {
      // never in the way of the page's own request
    }
    const response = fetch0.apply(this, arguments)
    if (spotifyPage) {
      response.then((r) => {
        const kind = r.ok && spotifySessionResponse(r.url)
        if (kind) return r.clone().json().then((body) => noteSpotifySession(kind, body))
      }).catch(() => {})
    }
    return response
  }
  const open0 = XMLHttpRequest.prototype.open
  const set0 = XMLHttpRequest.prototype.setRequestHeader
  const send0 = XMLHttpRequest.prototype.send
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__ycUrl = url
    return open0.apply(this, arguments)
  }
  XMLHttpRequest.prototype.setRequestHeader = function (k, v) {
    try {
      note(this.__ycUrl, k, v)
    } catch {
      // as above
    }
    return set0.apply(this, arguments)
  }
  if (spotifyPage) {
    XMLHttpRequest.prototype.send = function () {
      if (spotifySessionResponse(this.__ycUrl)) {
        this.addEventListener('load', () => {
          try {
            const kind = this.status >= 200 && this.status < 300 && spotifySessionResponse(this.responseURL)
            if (kind) noteSpotifySession(kind, this.responseType === 'json' ? this.response : JSON.parse(this.responseText))
          } catch {
            // The provider page still receives the unmodified response.
          }
        }, { once: true })
      }
      return send0.apply(this, arguments)
    }
  }
})()
