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
  const primary = () => getComputedStyle(document.documentElement).getPropertyValue('--primary').trim()
  /** Waits for the page to leave [from]; the fade takes about a second on the first change. */
  const recolored = async (from, budget = 4000) => {
    const t0 = Date.now()
    while (Date.now() - t0 < budget) {
      await sleep(50)
      const now = primary()
      if (now && now !== from) return now
    }
    return primary()
  }
  try {
    location.hash = '#/settings'
    for (let i = 0; i < 25; i++) {
      await sleep(300)
      if (document.querySelector('.swatch')) break
    }
    await sleep(400)
    const sw = () => [].slice.call(document.querySelectorAll('.swatch'))
    check('swatches', sw().length === 9, sw().length)
    const before = primary()
    sw()[4].click()
    const violet = await recolored(before)
    check('violet-applied', violet && violet !== before, before + ' -> ' + violet)
    check('violet-stored', JSON.parse(localStorage.getItem('yc.palette') || 'null') === 'violet', localStorage.getItem('yc.palette'))
    check('violet-aria', sw()[4].getAttribute('aria-checked') === 'true', '')
    sw()[8].click()
    await sleep(600)
    const input = document.querySelector('input[type=color]')
    check('custom-input', !!input, input && input.value)
    if (input) {
      input.value = '#ff2d55'
      input.dispatchEvent(new Event('change', { bubbles: true }))
      const custom = await recolored(primary())
      check('custom-applied', custom !== violet, violet + ' -> ' + custom)
      check('custom-stored', localStorage.getItem('yc.paletteCustom') === '"#ff2d55"', localStorage.getItem('yc.paletteCustom'))
      sw()[0].click()
      await sleep(600)
      check('cover-stored', JSON.parse(localStorage.getItem('yc.palette') || 'null') === 'cover', localStorage.getItem('yc.palette'))
      check('cover-hides-color', !document.querySelector('input[type=color]'), '')
    }
    sw()[1].click()
    check('warm-applied', (await recolored(violet)) !== violet, primary())
    finish(true)
  } catch (err) {
    results.boom = { pass: false, detail: String((err && err.stack) || err) }
    finish(false)
  }
})()
