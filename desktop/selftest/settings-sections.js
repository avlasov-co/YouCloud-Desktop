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
  setTimeout(() => finish(false), 60000)
  const check = (name, pass, detail) => { results[name] = { pass: !!pass, detail: String(detail) } }
  // selectors only: the page reads in the listener's language
  const card = (sel) => document.querySelector('.grid > section.card' + sel)
  const rows = () => [].slice.call(document.querySelectorAll('.card.services .acc-name')).map((x) => x.textContent)
  const barNames = () => [].slice.call(document.querySelectorAll('.search .services .service')).map((b) => b.title)
  try {
    localStorage.clear()
    location.hash = '#/settings'
    for (let i = 0; i < 40; i++) {
      await sleep(300)
      if (card('.services')) break
    }
    await sleep(600)
    check('sections-split', ['.services', '.library', '.spotify-sound', '.appearance', '.player-look'].every((s) => !!card(s)),
      [].slice.call(document.querySelectorAll('.grid > section.card')).length + ' cards')

    const first = rows()
    check('service-rows', first.length >= 4, first.join(','))
    // the rows redraw after every change, so pick the buttons fresh each time
    const minis = (i) => [].slice.call(document.querySelectorAll('.card.services .order'))[i].querySelectorAll('.mini')
    check('order-controls', document.querySelectorAll('.card.services .order').length === first.length, '')

    minis(0)[1].click() // move the first row down
    await sleep(600)
    const moved = rows()
    check('move-down', moved[0] === first[1] && moved[1] === first[0], first.join(',') + ' -> ' + moved.join(','))
    check('order-stored', JSON.parse(localStorage.getItem('yc.serviceOrder') || '[]').length > 0, localStorage.getItem('yc.serviceOrder'))

    const hiddenName = rows()[0]
    minis(0)[2].click() // hide it
    await sleep(700)
    check('hidden-row', !rows().includes(hiddenName), hiddenName + ' left in ' + rows().join(','))
    check('parked-chip', document.querySelectorAll('.card.services .parked .chip').length === 1, '')
    check('hidden-stored', JSON.parse(localStorage.getItem('yc.serviceHidden') || '[]').length === 1, localStorage.getItem('yc.serviceHidden'))
    check('topbar-shrunk', !barNames().includes(hiddenName), barNames().join(','))

    document.querySelector('.card.services .parked .chip').click()
    await sleep(700)
    check('chip-restores', rows().length === first.length && barNames().length >= first.length, rows().length + '/' + barNames().length)

    const reset = [].slice.call(document.querySelectorAll('.card.services .row-actions .btn')).find((b) => /Как было|Reset/.test(b.textContent))
    if (reset) reset.click()
    await sleep(600)
    const stored = JSON.parse(localStorage.getItem('yc.serviceOrder') || '[]')
    check('reset-clears', stored.length === 0 && JSON.parse(localStorage.getItem('yc.serviceHidden') || '[]').length === 0, localStorage.getItem('yc.serviceOrder'))
    finish(true)
  } catch (err) {
    results.boom = { pass: false, detail: String((err && err.stack) || err) }
    finish(false)
  }
})()
