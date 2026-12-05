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
  setTimeout(() => finish(false), 30000)
  const check = (name, pass, detail) => { results[name] = { pass: !!pass, detail: String(detail) } }
  const blur = () => getComputedStyle(document.documentElement).getPropertyValue('--glass-blur').trim()
  try {
    localStorage.removeItem('yc.eco')
    location.hash = '#/settings'
    for (let i = 0; i < 25; i++) {
      await sleep(300)
      if (document.querySelector('.swatch')) break
    }
    await sleep(400)
    const full = blur()
    check('blur-full', /32px/.test(full), full)
    check('eco-off', document.documentElement.dataset.eco === '', JSON.stringify(document.documentElement.dataset.eco))
    const switches = [].slice.call(document.querySelectorAll('[role=switch]'))
    check('switches', switches.length > 3, switches.length)
    const eco = switches.find((s) => /eco|эконом/i.test(s.getAttribute('aria-label') || ''))
    check('eco-switch-found', !!eco, switches.map((s) => s.getAttribute('aria-label')).join('|'))
    eco.click()
    await sleep(700)
    const cheap = blur()
    check('blur-eco', /10px/.test(cheap), full + ' -> ' + cheap)
    check('eco-flag', document.documentElement.dataset.eco === '1', document.documentElement.dataset.eco)
    check('eco-stored', localStorage.getItem('yc.eco') === 'true', localStorage.getItem('yc.eco'))
    eco.click()
    await sleep(700)
    check('eco-back', blur() === full && document.documentElement.dataset.eco === '', blur())
    check('eco-stored-off', localStorage.getItem('yc.eco') === 'false', localStorage.getItem('yc.eco'))
    finish(true)
  } catch (err) {
    results.boom = { pass: false, detail: String((err && err.stack) || err) }
    finish(false)
  }
})()
