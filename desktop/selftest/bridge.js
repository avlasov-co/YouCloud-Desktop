// phases: 2
// Self-test: the bridge as the site sees it — hello, refusals, frames that aren't the page, YouTube
// account state — and sign-ins (cookies) surviving a restart.
;(async () => {
  const { invoke } = window.__TAURI_INTERNALS__
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const results = {}
  const check = (name, pass, detail) => (results[name] = { pass: !!pass, detail: String(detail) })
  let seq = 9000
  const ask = (data, timeout = 5000) =>
    new Promise((resolve) => {
      const id = ++seq
      const on = (e) => {
        if (e.source !== window || e.data?.yc !== 'ext') return
        if ((data.kind === 'ping' && e.data.kind === 'hello') || (e.data.kind === 'response' && e.data.id === id)) {
          removeEventListener('message', on)
          resolve(e.data)
        }
      }
      addEventListener('message', on)
      window.postMessage({ yc: 'page', id, ...data }, location.origin)
      setTimeout(() => (removeEventListener('message', on), resolve(null)), timeout)
    })
  const phase = await invoke('selftest_phase')

  if (phase === '1') {
    const hello = await ask({ kind: 'ping' })
    const caps = JSON.stringify(hello?.capabilities ?? null)
    check('hello', hello?.host === 'desktop' && hello?.version === '0.13.0', JSON.stringify(hello))
    // A superset, not an equality: the bridge grows a capability whenever a service is added, and an
    // exact list here only ever goes stale.
    const wanted = ['sc-page-writes', 'sp-login', 'presence', 'am', 'local', 'ti', 'lf']
    const have = hello?.capabilities ?? []
    check('capabilities', wanted.every((c) => have.includes(c)), caps)
    check('proxy-base', /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{64}$/.test(hello?.proxyBase ?? ''), hello?.proxyBase)
    check('data-host', document.documentElement.dataset.host === 'desktop', document.documentElement.dataset.host)

    const evil = await ask({ kind: 'fetch', request: { url: 'https://evil.com/' } })
    check('refuses-foreign-host', evil?.error?.startsWith('not allowed'), JSON.stringify(evil))

    // A frame inside the page posting to it is not the page: the bridge must not answer it.
    let framed = false
    const watch = (e) => { if (e.data?.yc === 'ext' && e.data.id === 4242) framed = true }
    addEventListener('message', watch)
    const f = document.createElement('iframe')
    f.srcdoc = `<script>parent.postMessage({ yc: 'page', kind: 'fetch', id: 4242, request: { url: 'https://music.youtube.com/' } }, '*')<\/script>`
    document.body.appendChild(f)
    await sleep(2000)
    removeEventListener('message', watch)
    f.remove()
    check('ignores-frames', !framed, framed ? 'answered a frame' : 'no answer')

    const t0 = performance.now()
    const account = await ask({ kind: 'call', name: 'yt-account' }, 5000)
    check('yt-account-answers', account && 'value' in account && typeof account.value === 'boolean', `${JSON.stringify(account)} in ${Math.round(performance.now() - t0)} ms`)

    await invoke('selftest_cookie', { action: 'set' })
    const ok = Object.values(results).every((r) => r.pass)
    return invoke('selftest_done', { ok, results })
  }

  const names = await invoke('selftest_cookie', { action: 'get' })
  check('cookies-survive-restart', names.includes('YC_SELFTEST'), JSON.stringify(names))
  await invoke('selftest_done', { ok: Object.values(results).every((r) => r.pass), results })
})()
