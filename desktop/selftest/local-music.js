// Self-test: the listener's own music files. A fixture folder (a Cyrillic path, two tagged WAVs,
// a cover.jpg) is added; the library lists them with their tags; the loopback serves them by id —
// a byte range, the cover, nothing for an unknown id — and an <audio> element plays one; a typed
// relative path is refused; removing the folder empties the library.
;(async () => {
  const { invoke } = window.__TAURI_INTERNALS__
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const results = {}
  const check = (name, pass, detail) => (results[name] = { pass: !!pass, detail: String(detail) })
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
  check('audio-plays', played === true, `${played} t=${audio.currentTime} err=${audio.error?.code}`)

  await call('lo-remove-folder', { path: dir })
  const after = await call('lo-library')
  check('remove-folder', after.value?.tracks?.length === 0 && (await call('lo-folders')).value?.folders?.length === 0, JSON.stringify(after).slice(0, 200))

  await invoke('selftest_done', { ok: Object.values(results).every((r) => r.pass), results })
})()
