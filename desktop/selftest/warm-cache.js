;(async () => {
  const invoke = window.__TAURI_INTERNALS__.invoke
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const results = {}
  let done = false
  const finish = (ok) => { if (done) return; done = true; invoke('selftest_done', { ok: !!ok && Object.values(results).every((r) => r.pass), results }) }
  setTimeout(() => finish(false), 120000)
  const check = (n, p, d) => { results[n] = { pass: !!p, detail: String(d) } }

  const open = () => new Promise((res, rej) => {
    const req = indexedDB.open('youcloud-cache', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('home', { keyPath: 'key' })
    req.onsuccess = () => res(req.result)
    req.onerror = () => rej(req.error)
  })
  const keys = async () => {
    try {
      const db = await open()
      return await new Promise((res) => {
        const tx = db.transaction('home', 'readonly')
        const req = tx.objectStore('home').getAllKeys()
        req.onsuccess = () => res(req.result.map(String))
        req.onerror = () => res([])
      })
    } catch { return [] }
  }
  // The key is `schema:service:account:lang` (homeCache.ts).
  const servicesIn = (list) => new Set(list.map((k) => k.split(':')[1]))

  try {
    // Read before the page has had a chance to warm anything: a fresh profile starts with no cache.
    const empty = servicesIn(await keys())
    location.hash = '#/home'
    for (let i = 0; i < 40; i++) { await sleep(300); if (document.querySelector('.home')) break }
    const own = servicesIn(await keys())
    check('own-home-cached', own.size >= 1, [...own].join(','))
    let later = own
    for (let i = 0; i < 75; i++) {
      await sleep(1000)
      later = servicesIn(await keys())
      if (later.size > own.size) break
    }
    check('neighbours-warmed', later.size > empty.size + 1, 'start=' + [...empty].join(',') + ' own=' + [...own].join(',') + ' later=' + [...later].join(','))
    finish(true)
  } catch (err) { results.boom = { pass: false, detail: String((err && err.stack) || err) }; finish(false) }
})()
