;(async () => {
  const invoke = window.__TAURI_INTERNALS__.invoke
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const results = {}
  let done = false
  const finish = (ok) => {
    if (done) return
    done = true
    invoke('selftest_done', { ok: !!ok && Object.values(results).every((r) => r.pass), results })
  }
  setTimeout(() => finish(false), 40000)
  const check = (name, pass, detail) => { results[name] = { pass: !!pass, detail: String(detail) } }

  const now = Date.now()
  const plays = [
    { id: 'sc:1', at: now - 60000, playedMs: 90000, service: 'sc', title: 'Selftest One', artist: 'Tester', cover: null, duration: 200 },
    { id: 'sc:2', at: now - 70000, playedMs: 90000, service: 'sc', title: 'Selftest Two', artist: 'Tester', cover: null, duration: 200 },
    { id: 'sc:3', at: now - 3 * 86400000, playedMs: 90000, service: 'sc', title: 'Selftest Old', artist: 'Tester', cover: null, duration: 200 },
  ]

  // The chronology is read once, when the app starts, so the first pass seeds it and reloads.
  if (!sessionStorage.getItem('yc.selftest.seeded')) {
    localStorage.setItem('yc.plays', JSON.stringify(plays))
    sessionStorage.setItem('yc.selftest.seeded', '1')
    location.hash = '#/history'
    location.reload()
    return
  }
  try {
    location.hash = '#/history'
    for (let i = 0; i < 30; i++) {
      await sleep(300)
      if ((document.body.innerText || '').indexOf('Selftest One') >= 0) break
    }
    await sleep(400)
    const text = document.body.innerText || ''
    check('newest', text.indexOf('Selftest One') >= 0, text.slice(0, 140).replace(/\s+/g, ' '))
    check('second', text.indexOf('Selftest Two') >= 0, '')
    check('older-day', text.indexOf('Selftest Old') >= 0, '')
    const heads = [].slice.call(document.querySelectorAll('h2')).map((h) => h.textContent.trim()).filter(Boolean)
    check('two-days', heads.length >= 2, heads.join(' | '))
    const clear = [].slice.call(document.querySelectorAll('button')).find((b) => /Очистить|Clear/i.test(b.textContent || ''))
    check('clear-button', !!clear, '')
    clear && clear.click()
    await sleep(700)
    check('cleared', JSON.parse(localStorage.getItem('yc.plays') || '[]').length === 0, localStorage.getItem('yc.plays'))
    check('empty-state', /нечего|Nothing to show/i.test(document.body.innerText || ''), '')
    finish(true)
  } catch (err) {
    results.boom = { pass: false, detail: String((err && err.stack) || err) }
    finish(false)
  }
})()
