// Self-test: the shell itself — origin, the site renders, a hash route survives a reload, and
// localStorage persists across it. Runs on every page load; state rides in localStorage.
;(async () => {
  const { invoke } = window.__TAURI_INTERNALS__
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const until = async (test) => {
    for (let i = 0; i < 150; i++) {
      const result = test()
      if (result) return result
      await sleep(100)
    }
    return null
  }
  const rendered = () => until(() => document.getElementById('app')?.children.length)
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
  const entry = await until(() => document.querySelector('.topbar .end > button[aria-label="Library"], .topbar .end > button[aria-label="Медиатека"]'))
  entry?.click()
  const apple = await until(() => [...document.querySelectorAll('.library .sources [role="radio"]')].find((button) => button.textContent.includes('Apple Music')))
  check('desktop-library-opens', location.hash === '#/library' && !!apple, location.hash)
  apple?.click()
  const settings = await until(() => document.querySelector('.library .btn.tonal'))
  check('signed-out-library-opens-settings', location.hash === '#/library/am' && !!settings, location.hash)
  settings?.click()
  check('library-settings-route', !!await until(() => location.hash === '#/settings'), location.hash)
  localStorage.removeItem('yc-selftest-phase')
  localStorage.removeItem('yc-selftest-results')
  await invoke('selftest_done', { ok: Object.values(results).every((r) => r.pass), results })
})()
