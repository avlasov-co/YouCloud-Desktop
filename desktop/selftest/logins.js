// Self-test: every sign-in and renewal flow, against local fixture pages that behave as the
// services' do (cookie after sign-in, API calls carrying the token, Yandex's #access_token return).
// Needs YOUCLOUD_SELFTEST_FIXTURES=1 (desktop/scripts/selftest.sh sets it for this script).
;(async () => {
  const { invoke } = window.__TAURI_INTERNALS__
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const results = {}
  const check = (name, pass, detail) => (results[name] = { pass: !!pass, detail: String(detail) })
  let seq = 7000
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
  /** The next message of [kind] the bridge sends the page (a token, an event). */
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
  const windows = () => invoke('selftest_windows')
  const closed = async (label) => {
    for (let i = 0; i < 30; i++) {
      if (!(await windows()).includes(label)) return true
      await sleep(200)
    }
    return false
  }

  // SoundCloud: the session cookie its site sets after sign-in is handed over.
  let token = next('sc-token')
  const scLogin = await call('sc-login')
  const sc = await token
  check('sc-login', scLogin.value === true && sc?.token === 'newtok', `${JSON.stringify(scLogin)} → ${JSON.stringify(sc)}`)
  check('sc-login-window-closes', await closed('login-sc'), JSON.stringify(await windows()))
  const scToken = await call('sc-token')
  check('sc-token', scToken.value === 'newtok', JSON.stringify(scToken))
  // Renewal: the cookie still holds the stale token, so its site is asked in a hidden window and
  // the token it sends its API is taken.
  const t0 = performance.now()
  const renewed = await call('sc-renew', { stale: 'newtok' })
  check('sc-renew', renewed.value === 'renewed', `${JSON.stringify(renewed)} in ${Math.round(performance.now() - t0)} ms`)
  check('sc-renew-window-closes', await closed('renew-sc'), JSON.stringify(await windows()))

  // Yandex: the token in the return address, caught before that page loads.
  token = next('ya-token')
  await call('ya-login')
  const ya = await token
  check('ya-login', ya?.token === 'T' && ya?.expiresIn === 31536000, JSON.stringify(ya))
  check('ya-login-window-closes', await closed('login-ya'), JSON.stringify(await windows()))

  // YouTube: signed in once its cookie is there; the page is told to look again.
  const event = next('event')
  const before = await call('yt-account')
  await call('yt-login')
  const session = await event
  const after = await call('yt-account')
  check('yt-login', before.value === false && session?.event === 'session' && session?.service === 'yt' && after.value === true, `${JSON.stringify(before)} ${JSON.stringify(session)} ${JSON.stringify(after)}`)
  check('yt-login-window-closes', await closed('login-yt'), JSON.stringify(await windows()))

  // Spotify: the token its page sends its API, kept in the app; the site gets a handle.
  token = next('sp-token')
  await call('sp-login')
  const sp = await token
  check('sp-login', /^desktop-sp-/.test(sp?.token ?? '') && sp?.clientToken === 'desktop' && sp?.expiresAt > Date.now(), JSON.stringify(sp))
  check('sp-login-window-closes', await closed('login-sp'), JSON.stringify(await windows()))
  const spHas = await call('sp-token')
  check('sp-token', spHas.value === true, JSON.stringify(spHas))
  const spRenew = await call('sp-renew', { stale: sp?.token })
  check('sp-renew', /^desktop-sp-/.test(spRenew.value?.token ?? '') && spRenew.value.token !== sp?.token, JSON.stringify(spRenew))
  const spSame = await call('sp-renew', { stale: 'something-else' })
  check('sp-renew-keeps-a-good-session', spSame.value?.token === spRenew.value?.token, JSON.stringify(spSame))

  await invoke('selftest_done', { ok: Object.values(results).every((r) => r.pass), results })
})()
