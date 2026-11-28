// Self-test: a SoundCloud like that hits its captcha, is shown in the page that made the request,
// and goes through on the retry once the check is passed — against a fixture "SoundCloud" whose
// API refuses with a captcha address until /flip. Needs YOUCLOUD_SELFTEST_FIXTURES=1.
;(async () => {
  const { invoke } = window.__TAURI_INTERNALS__
  const results = {}
  const check = (name, pass, detail) => (results[name] = { pass: !!pass, detail: String(detail) })
  let seq = 8000
  const call = (name, args, timeout = 60000) =>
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
  const base = await invoke('selftest_fixtures')
  const like = { url: `${base}/scapi/users/1/track_likes/2`, method: 'PUT', token: 't' }

  const first = await call('sc-request', like)
  let captcha = null
  try { captcha = JSON.parse(first.value?.body ?? '{}').url } catch {}
  check('first-write-meets-captcha', first.value?.status === 403 && /captcha-delivery\.com/.test(captcha ?? ''), JSON.stringify(first))

  const shown = await call('sc-captcha', { url: captcha })
  check('captcha-shown-in-that-page', shown.value === true && (await invoke('selftest_visible', { label: 'sc-page' })) === true, JSON.stringify(shown))

  await fetch(`${base}/flip`, { mode: 'no-cors' })
  const retry = await call('sc-request', like)
  check('retry-goes-through', retry.value?.status === 200, JSON.stringify(retry))
  check('page-hides-after-success', (await invoke('selftest_visible', { label: 'sc-page' })) === false, 'visible after 2xx?')

  const again = await call('sc-captcha', { url: captcha })
  check('stale-captcha-refused', !!again.error, JSON.stringify(again))
  const other = await call('sc-request', { url: `${base}/scapi/me/tracks`, method: 'GET', token: 't' })
  check('only-likes-and-follows', !!other.error, JSON.stringify(other))
  const fake = await call('sc-captcha', { url: 'https://evil.com/' })
  check('only-datadome-captchas', !!fake.error, JSON.stringify(fake))

  await invoke('selftest_done', { ok: Object.values(results).every((r) => r.pass), results })
})()
