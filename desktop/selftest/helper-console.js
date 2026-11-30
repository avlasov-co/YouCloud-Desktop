// Self-test: no console window appears while the app runs — at start (the helper is started for
// the site's hello), while YouTube plays (the helper runs yt-dlp, which runs a JavaScript runtime)
// and after the helper is restarted. Console windows are watched the whole time, every 250 ms, so
// one that flashes up and goes is seen too. Meant for the installed release build on Windows
// (.github/workflows/build-desktop.yml); elsewhere there are no console windows to see.
// Whether YouTube answers with a link doesn't matter here (CI addresses are often refused): that
// the helper answered at all shows its pipes still work.
;(async () => {
  const { invoke } = window.__TAURI_INTERNALS__
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const results = {}
  const check = (name, pass, detail) => (results[name] = { pass: !!pass, detail: String(detail) })
  let seq = 8000
  const ask = (data, timeout = 240000) =>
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
  const seen = new Set()
  let watching = true
  ;(async () => {
    while (watching) {
      for (const w of await invoke('selftest_console_windows')) seen.add(w)
      await sleep(250)
    }
  })()
  const phase = async (name, run) => {
    seen.clear()
    const detail = await run()
    await sleep(1500)
    check(`no-console-${name}`, seen.size === 0, seen.size ? [...seen].join(' | ') : detail)
  }
  // An answer from the helper, whatever YouTube said: the pipes work.
  const answered = (r) => r && (r.value !== undefined || (r.error && r.error !== 'timeout' && !/Helper/.test(r.error)))

  await phase('startup', async () => {
    await ask({ kind: 'ping' }, 10000)
    await sleep(4000)
    return 'none'
  })
  let stream
  await phase('playback', async () => {
    stream = await ask({ kind: 'yt-stream', videoId: 'dQw4w9WgXcQ' })
    return JSON.stringify(stream).slice(0, 200)
  })
  check('helper-answers', answered(stream), JSON.stringify(stream).slice(0, 300))
  let again
  await phase('restart', async () => {
    await invoke('selftest_restart_helper')
    again = await ask({ kind: 'yt-stream', videoId: 'dQw4w9WgXcQ', fresh: true })
    return JSON.stringify(again).slice(0, 200)
  })
  check('helper-answers-after-restart', answered(again), JSON.stringify(again).slice(0, 300))
  watching = false
  await invoke('selftest_done', { ok: Object.values(results).every((r) => r.pass), results })
})()
