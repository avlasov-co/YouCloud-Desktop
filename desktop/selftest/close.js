// Self-test (run by scripts/close-test.sh): a hidden service window is open (the SoundCloud page a
// like went through), then the listener closes the main window. The app must quit, not linger.
;(async () => {
  const { invoke } = window.__TAURI_INTERNALS__
  const base = await invoke('selftest_fixtures')
  await new Promise((resolve) => {
    const on = (e) => { if (e.data?.yc === 'ext' && e.data.id === 4321) { removeEventListener('message', on); resolve() } }
    addEventListener('message', on)
    window.postMessage({ yc: 'page', kind: 'call', id: 4321, name: 'sc-request', args: { url: `${base}/scapi/users/1/track_likes/2`, method: 'PUT', token: 't' } }, location.origin)
  })
  console.log('hidden windows:', JSON.stringify(await invoke('selftest_windows')))
  await invoke('selftest_close_main')
})()
