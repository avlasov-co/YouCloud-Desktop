// In the app's own windows on a service's site (sign-in, renewal): notes the token that site's
// page sends its API, where the Electron/extension builds read it off the request headers —
// Tauri can't see the webview's requests. Rust reads window.__ycCaptured (src-tauri/src/logins.rs).
// window.__ycCapture (set just before this) says which addresses count: { sc: [...], sp: [...], am: [...] }.
;(() => {
  const cfg = window.__ycCapture
  if (!cfg || window.__ycCaptured) return
  const got = (window.__ycCaptured = {})
  const matches = (list, url) => list.some((p) => url.startsWith(p))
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
    return fetch0.apply(this, arguments)
  }
  const open0 = XMLHttpRequest.prototype.open
  const set0 = XMLHttpRequest.prototype.setRequestHeader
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
})()
