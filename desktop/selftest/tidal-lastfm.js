// Self-test: Tidal's and Last.fm's sign-in windows, against local fixture pages (see selftest.rs).
// Tidal is the interesting one: the code has to be taken off the return address *before* that page
// is asked for, so the fixture page for it fails the test out loud if it ever loads.
// Needs YOUCLOUD_SELFTEST_FIXTURES=1 (desktop/scripts/selftest.sh sets it for this script).
;(async () => {
  const done = (ok, extra) => window.__TAURI_INTERNALS__.invoke('selftest_done', { ok, results: { ...results, ...(extra || {}) } })
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const results = {}
  const check = (name, pass, detail) => (results[name] = { pass: !!pass, detail: String(detail) })
  let seq = 7400
  const call = (name, args, timeout = 30000) =>
    new Promise((resolve) => {
      const id = ++seq
      const on = (e) => {
        if (e.source === window && e.data?.yc === 'ext' && e.data.kind === 'response' && e.data.id === id) {
          removeEventListener('message', on)
          resolve(e.data)
        }
      }
      addEventListener('message', on)
      window.postMessage({ yc: 'page', kind: 'call', id, name, args }, location.origin)
      setTimeout(() => (removeEventListener('message', on), resolve({ error: 'timeout' })), timeout)
    })
  const next = (kind, timeout = 20000) =>
    new Promise((resolve) => {
      const on = (e) => {
        if (e.source === window && e.data?.yc === 'ext' && e.data.kind === kind) {
          removeEventListener('message', on)
          resolve(e.data)
        }
      }
      addEventListener('message', on)
      setTimeout(() => (removeEventListener('message', on), resolve(null)), timeout)
    })
  const windows = () => window.__TAURI_INTERNALS__.invoke('selftest_windows')
  const gone = async (label) => {
    for (let i = 0; i < 40; i++) {
      if (!(await windows()).includes(label)) return true
      await sleep(200)
    }
    return false
  }
  try {
  const base = await window.__TAURI_INTERNALS__.invoke('selftest_fixtures')
  check('fixtures-are-there', !!base, String(base))

  // Tidal: the app opens the address the page made, and the code arrives before Tidal's own page
  // would have been asked for. A wrong address is refused without opening anything.
  const refused = await call('ti-login', { url: `${base}/not-tidal` })
  check('ti-login-refuses-another-address', refused.error === 'not Tidal\'s sign-in address', JSON.stringify(refused))
  check('ti-login-refused-opens-nothing', !(await windows()).includes('login-ti'), JSON.stringify(await windows()))

  const code = next('ti-code')
  const opened = await call('ti-login', { url: `${base}/ti/auth?client_id=C&redirect_uri=${encodeURIComponent(`${base}/ti/complete`)}` })
  const got = await code
  check('ti-login-hands-the-code-back', opened.value === true && got?.token === 'C1', `${JSON.stringify(opened)} → ${JSON.stringify(got)}`)
  check('ti-login-window-closes', await gone('login-ti'), JSON.stringify(await windows()))
  // The page that would have shown the code must never have loaded: it would have told the fixture
  // server if it had.
  const loaded = await window.__TAURI_INTERNALS__.invoke('selftest_tidal_complete_loaded')
  check('tidal-complete-page-never-loads', loaded === false, String(loaded))

  // Last.fm: the app shows Last.fm's own allow page and keeps it until the page asks for it back.
  const lfRefused = await call('lf-login', { url: 'https://evil.test/api/auth/?api_key=K' })
  check('lf-login-refuses-another-address', !!lfRefused.error, JSON.stringify(lfRefused))
  const lf = await call('lf-login', { url: `${base}/lf/auth/?api_key=K&token=T` })
  check('lf-login-opens-the-allow-page', lf.value === true && (await windows()).includes('login-lf'), `${JSON.stringify(lf)} ${JSON.stringify(await windows())}`)
  await call('lf-login-close')
  check('lf-login-window-closes-when-asked', await gone('login-lf'), JSON.stringify(await windows()))

  done(Object.values(results).every((r) => r.pass))
  } catch (e) {
  results['threw'] = { pass: false, detail: String(e && e.stack || e) }
  done(false)
  }
})()
