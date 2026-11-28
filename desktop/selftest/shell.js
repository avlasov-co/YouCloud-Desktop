// Self-test: the shell itself — origin, the site renders, a hash route survives a reload, and
// localStorage persists across it. Runs on every page load; state rides in localStorage.
;(async () => {
  const { invoke } = window.__TAURI_INTERNALS__
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const rendered = async () => {
    for (let i = 0; i < 150; i++) {
      if (document.getElementById('app')?.children.length) return true
      await sleep(100)
    }
    return false
  }
  const results = JSON.parse(localStorage.getItem('yc-selftest-results') ?? '{}')
  const check = (name, pass, detail) => (results[name] = { pass: !!pass, detail: String(detail) })
  const phase = localStorage.getItem('yc-selftest-phase')
  if (!phase) {
    check('app-origin', ['tauri://localhost', 'https://tauri.localhost'].includes(location.origin), location.origin)
    check('renders', await rendered(), document.getElementById('app')?.children.length ?? 'no #app')
    localStorage.setItem('yc-selftest-phase', 'reloaded')
    localStorage.setItem('yc-selftest-results', JSON.stringify(results))
    location.hash = '#/artist/123'
    location.reload()
    return
  }
  check('localstorage-survives-reload', phase === 'reloaded', phase)
  check('hash-route-renders-after-reload', location.hash === '#/artist/123' && (await rendered()), location.hash)
  localStorage.removeItem('yc-selftest-phase')
  localStorage.removeItem('yc-selftest-results')
  await invoke('selftest_done', { ok: Object.values(results).every((r) => r.pass), results })
})()
