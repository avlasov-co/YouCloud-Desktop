// The page half of the desktop app's bridge: speaks to the YouCloud site the way the extension's
// bridge.js and Masaki's preload do — window messages marked yc — and answers through the app's
// commands (src-tauri/src/bridge.rs). Runs in the main window's top frame only.
;(() => {
  if (window.top !== window || window.__ycBridge) return
  window.__ycBridge = true
  const { invoke } = window.__TAURI_INTERNALS__

  // At once, before the first paint: the site fits itself to the app.
  const mark = () => {
    document.documentElement.dataset.host = 'desktop'
    return true
  }
  if (!(document.documentElement && mark())) {
    new MutationObserver((_, o) => document.documentElement && mark() && o.disconnect()).observe(document, { childList: true })
  }

  const reply = (data) => window.postMessage({ yc: 'ext', ...data }, location.origin)
  const token = (t) => reply({ kind: t.kind, token: t.token, expiresIn: t.expiresIn, clientToken: t.clientToken, expiresAt: t.expiresAt })
  const hello = () =>
    invoke('yc_hello').then((h) => {
      reply({ kind: 'hello', version: h.version, host: 'desktop', capabilities: h.capabilities, proxyBase: h.proxyBase })
      for (const t of h.tokens ?? []) token(t)
    })
  const answer = (id, ask) =>
    ask.then(
      (a) => reply({ kind: 'response', id, ...(a ?? { error: 'no answer' }) }),
      (e) => reply({ kind: 'response', id, error: String(e?.message ?? e) }),
    )

  addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== location.origin) return
    const d = event.data
    if (!d || typeof d !== 'object' || d.yc !== 'page') return
    if (d.kind === 'ping') hello()
    else if (d.kind === 'fetch') answer(d.id, invoke('yc_fetch', { request: d.request }))
    else if (d.kind === 'call') answer(d.id, invoke('yc_call', { name: String(d.name), args: d.args && typeof d.args === 'object' ? { ...d.args } : null }))
    else if (d.kind === 'yt-stream') answer(d.id, invoke('yc_yt_stream', { videoId: String(d.videoId), fresh: !!d.fresh, live: !!d.live, video: !!d.video }))
    else if (d.kind === 'presence') invoke('yc_presence', { track: d.track ?? null }).catch(() => {})
  })

  window.__TAURI__.event.listen('yc:token', (e) => token(e.payload))
  window.__TAURI__.event.listen('yc:event', (e) => reply({ ...e.payload, event: e.payload.kind, kind: 'event' }))
  hello()
})()
