// Self-test: the listener's own music files. A fixture folder (a Cyrillic path, two tagged WAVs,
// a cover.jpg) is added; the library lists them with their tags; the loopback serves them by id —
// a byte range, the cover, nothing for an unknown id — and an <audio> element plays one; a typed
// relative path is refused; removing the folder empties the library.
;(async () => {
  const { invoke } = window.__TAURI_INTERNALS__
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const results = {}
  const check = (name, pass, detail) => (results[name] = { pass: !!pass, detail: String(detail) })
  // Stuck somewhere: report what got this far, before the app's hard limit hides it all.
  let step = 'start'
  setTimeout(() => invoke('selftest_done', { ok: false, results: { ...results, watchdog: { pass: false, detail: `stuck at ${step}` } } }), 85000)
  let seq = 9000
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

  const { proxyBase, capabilities } = await invoke('yc_hello')
  check('capability', capabilities.includes('local'), JSON.stringify(capabilities))
  const dir = await invoke('selftest_local_fixture')
  const before = await call('lo-folders')
  check('no-folders-yet', Array.isArray(before.value?.folders) && before.value.folders.length === 0, JSON.stringify(before))
  const added = await call('lo-add-folder', { path: dir })
  check('add-folder', added.value?.count === 2, JSON.stringify(added))
  const refused = await call('lo-add-folder', { path: 'relative/music' })
  check('relative-path-refused', !!refused.error, JSON.stringify(refused))

  const lib = await call('lo-library')
  const tracks = lib.value?.tracks ?? []
  const one = tracks.find((t) => t.title === 'One')
  const two = tracks.find((t) => t.title === 'Два')
  check('library-tags', tracks.length === 2 && one?.artists?.[0] === 'Band' && one.album === 'LP' && one.trackNo === 1 && one.duration === 2 && two?.artists?.[0] === 'Группа', JSON.stringify(lib).slice(0, 400))
  check('no-paths-to-the-site', !JSON.stringify(lib).includes(dir), 'paths stay in the app')
  check('ids', tracks.every((t) => /^lo:t:[0-9a-f]{16}$/.test(t.id)), tracks.map((t) => t.id).join(' '))

  const part = await fetch(`${proxyBase}/lo/${one?.id}`, { headers: { Range: 'bytes=0-99' } })
  const bytes = new Uint8Array(await part.arrayBuffer())
  check('range', part.status === 206 && bytes.length === 100 && part.headers.get('content-type') === 'audio/wav' && /^bytes 0-99\/\d+$/.test(part.headers.get('content-range') ?? ''), `${part.status} ${bytes.length} ${part.headers.get('content-type')} ${part.headers.get('content-range')}`)
  const size = Number((part.headers.get('content-range') ?? '').split('/')[1])
  const whole = await fetch(`${proxyBase}/lo/${one?.id}`)
  const got = (await whole.arrayBuffer()).byteLength
  check('whole-file', whole.status === 200 && got === size && size > 32000, `${whole.status} ${got} of ${size}`)
  const unknown = await fetch(`${proxyBase}/lo/lo:t:0000000000000000`)
  check('unknown-id-404', unknown.status === 404, unknown.status)
  const art = await fetch(`${proxyBase}/lo-art/${one?.id}`)
  check('cover', art.status === 200 && art.headers.get('content-type') === 'image/jpeg', `${art.status} ${art.headers.get('content-type')}`)
  check('art-flag', one?.art === true, JSON.stringify(one))

  const audio = new Audio(`${proxyBase}/lo/${one?.id}`)
  audio.muted = true
  let played = false
  try {
    await audio.play()
    for (let i = 0; i < 50 && !(audio.currentTime > 0); i++) await sleep(100)
    played = audio.currentTime > 0
  } catch (e) {
    played = String(e)
  }
  audio.pause()
  step = 'audio-plays'
  check('audio-plays', played === true, `${played} t=${audio.currentTime} err=${audio.error?.code}`)

  // The site: the «Мои файлы» tab, the Settings card with the folder, the files listed, one played
  // through the player — its <audio> takes the sound from the loopback.
  const until = async (f, ms = 10000) => {
    for (let i = 0; i < ms / 200; i++) {
      const v = await f()
      if (v) return v
      await sleep(200)
    }
    return null
  }
  let heard = null
  const play0 = HTMLMediaElement.prototype.play
  HTMLMediaElement.prototype.play = function () {
    heard = this
    return play0.apply(this, arguments)
  }
  const tab = await until(() => [...document.querySelectorAll('.services button')].find((b) => /Мои файлы|My files/.test(b.getAttribute('aria-label') ?? '')))
  step = 'ui-tab'
  check('ui-tab', !!tab, [...document.querySelectorAll('.services button')].map((b) => b.getAttribute('aria-label')).join(','))
  location.hash = '#/settings'
  const card = await until(() => document.querySelector('.local-folders'))
  step = 'ui-settings-folders'
  check('ui-settings-folders', !!card && card.textContent.includes(dir), card ? card.textContent.replace(/\s+/g, ' ').slice(0, 200) : 'no card')
  location.hash = '#/set/lo:all'
  const listed = await until(() => {
    const text = document.querySelector('main')?.textContent ?? ''
    return text.includes('One') && text.includes('Два')
  })
  step = 'ui-files-listed'
  check('ui-files-listed', !!listed, (document.querySelector('main')?.textContent ?? '').replace(/\s+/g, ' ').slice(0, 200))
  check('ui-no-like', document.querySelectorAll('button.heart').length === 0, document.querySelectorAll('button.heart').length)
  const playOne = [...document.querySelectorAll('button.art')].find((b) => /One/.test(b.getAttribute('aria-label') ?? ''))
  playOne?.click()
  const going = await until(() => heard && heard.src.startsWith(`${proxyBase}/lo/`) && heard.currentTime > 0 && heard)
  step = 'ui-plays-from-loopback'
  check('ui-plays-from-loopback', !!going, heard ? `${heard.src} t=${heard.currentTime} err=${heard.error?.code}` : 'nothing played')
  heard?.pause()

  await call('lo-remove-folder', { path: dir })
  const after = await call('lo-library')
  step = 'remove-folder'
  check('remove-folder', after.value?.tracks?.length === 0 && (await call('lo-folders')).value?.folders?.length === 0, JSON.stringify(after).slice(0, 200))

  await invoke('selftest_done', { ok: Object.values(results).every((r) => r.pass), results })
})()
