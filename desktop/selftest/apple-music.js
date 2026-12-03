// Self-test: the three ways into Apple Music, against fixture pages and a fixture Apple Music API
// that answer only correctly signed requests (YOUCLOUD_SELFTEST_FIXTURES=1):
//  - a pasted media-user-token cookie (the web player's API, its token captured from music.apple.com);
//  - signing in on music.apple.com in an app window (same API);
//  - the listener's own developer token with MusicKit's sign-in (Apple's official API).
;(async () => {
  const { invoke } = window.__TAURI_INTERNALS__
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const results = {}
  const check = (name, pass, detail) => (results[name] = { pass: !!pass, detail: String(detail) })
  setTimeout(() => invoke('selftest_done', { ok: false, results: { ...results, watchdog: { pass: false, detail: 'Apple Music checks timed out' } } }), 85_000)
  let seq = 5000
  const ask = (data, timeout = 40000) =>
    new Promise((resolve) => {
      const id = ++seq
      const on = (e) => {
        if (e.source === window && e.data?.yc === 'ext' && e.data.kind === 'response' && e.data.id === id) {
          removeEventListener('message', on)
          resolve(e.data)
        }
      }
      addEventListener('message', on)
      window.postMessage({ yc: 'page', id, ...data }, location.origin)
      setTimeout(() => (removeEventListener('message', on), resolve({ error: 'timeout' })), timeout)
    })
  const next = (kind, timeout = 30000) =>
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
  const closed = async (label) => {
    for (let i = 0; i < 30; i++) {
      if (!(await invoke('selftest_windows')).includes(label)) return true
      await sleep(200)
    }
    return false
  }
  const storefront = (token) => ask({ kind: 'fetch', request: { url: 'https://api.music.apple.com/v1/me/storefront', headers: token ? { 'music-user-token': token } : {} } })

  // 1. A pasted cookie.
  const pasted = await ask({ kind: 'call', name: 'am-cookie', args: { token: 'PASTED' } })
  const handle = pasted.value?.token
  check('cookie-gives-a-handle', /^desktop-am-/.test(handle ?? ''), JSON.stringify(pasted))
  const sf1 = await storefront(handle)
  check('cookie-signs-requests', sf1.status === 200 && JSON.parse(sf1.body ?? '{}').data?.[0]?.id === 'es', JSON.stringify(sf1).slice(0, 300))
  const badCookie = await ask({ kind: 'call', name: 'am-cookie', args: { token: 'a;b' } })
  check('bad-cookie-refused', !!badCookie.error, JSON.stringify(badCookie))

  // 2. Signing in on music.apple.com (no developer token set).
  await invoke('selftest_forget_cookie', { url: (await invoke('selftest_fixtures')) + '/', name: 'media-user-token' })
  let token = next('am-token')
  const login = await ask({ kind: 'call', name: 'am-login' })
  const web = await token
  check('web-login', login.value === true && /^desktop-am-/.test(web?.token ?? ''), `${JSON.stringify(login)} → ${JSON.stringify(web)}`)
  check('web-login-window-closes', await closed('login-am'), JSON.stringify(await invoke('selftest_windows')))
  const sf2 = await storefront(web?.token)
  check('web-login-signs-requests', sf2.status === 200, JSON.stringify(sf2).slice(0, 200))

  // 3. The listener's own developer token and MusicKit's sign-in.
  await invoke('selftest_developer_token', { token: 'eyJhbGciOiJFUzI1NiJ9.eyJpc3MiOiJUIn0.c2ln' })
  token = next('am-token')
  await ask({ kind: 'call', name: 'am-login' })
  const official = await token
  check('official-login', official?.token === 'MUT', JSON.stringify(official))
  check('official-login-window-closes', await closed('login-am'), JSON.stringify(await invoke('selftest_windows')))
  const sf3 = await storefront('MUT')
  check('official-signs-requests', sf3.status === 200, JSON.stringify(sf3).slice(0, 200))
  const wrong = await storefront('NOT-MUT')
  check('fixture-refuses-wrong-token', wrong.status === 401, JSON.stringify(wrong).slice(0, 200))

  // 4. The site itself: the Settings card, signing in through it (music.apple.com's way), the library.
  await invoke('selftest_developer_token', { token: null })
  await invoke('selftest_forget_cookie', { url: (await invoke('selftest_fixtures')) + '/', name: 'media-user-token' })
  const until = async (f, ms = 10000) => {
    for (let i = 0; i < ms / 200; i++) {
      const v = await f()
      if (v) return v
      await sleep(200)
    }
    return null
  }
  location.hash = '#/settings'
  const row = await until(() => [...document.querySelectorAll('.account')].find((r) => r.textContent.includes('Apple Music')))
  check('settings-card', !!row, row ? row.textContent.trim().slice(0, 120) : 'no Apple Music card')
  // Step 3's MusicKit sign-in reached the site too (signed in as 'MUT'): out first, through the card.
  const out = row && [...row.querySelectorAll('button')].find((b) => b.classList.contains('outlined'))
  out?.click()
  const signIn = await until(() => [...document.querySelectorAll('.account')].find((r) => r.textContent.includes('Apple Music'))?.querySelector('button.filled'))
  check('settings-sign-out', !!signIn && JSON.parse(localStorage.getItem('yc.acc.am') ?? 'null') === null, localStorage.getItem('yc.acc.am'))
  signIn?.click()
  const acc = await until(() => {
    const a = JSON.parse(localStorage.getItem('yc.acc.am') ?? 'null')
    return a?.storefront ? a : null
  }, 20000)
  check('settings-sign-in', acc?.token === 'desktop-am-web' && acc.storefront === 'es', JSON.stringify(acc))
  location.hash = '#/set/am:library'
  const rows = await until(() => {
    const text = document.querySelector('main')?.textContent ?? document.body.textContent
    return text.includes('Library Only') && text.includes('Song') ? true : null
  })
  check('library-lists-songs', !!rows, (document.querySelector('main') ?? document.body).textContent.replace(/\s+/g, ' ').slice(0, 300))
  check('no-like-on-apple-music', document.querySelectorAll('button.heart').length === 0, document.querySelectorAll('button.heart').length)

  await invoke('selftest_done', { ok: Object.values(results).every((r) => r.pass), results })
})()
