// Self-test: YouTube's sound from yt-dlp and the status in Discord, through the Go helper as the
// app's sidecar. Run by desktop/scripts/ytstream-test.mjs, which provides a stand-in yt-dlp and
// Discord (YOUCLOUD_YTDLP, YOUCLOUD_DISCORD_PIPE) and checks what Discord was told.
;(async () => {
  const results = {}
  const check = (name, pass, detail) => (results[name] = { pass: !!pass, detail: String(detail) })
  let seq = 6000
  const ask = (data, timeout = 60000) =>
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
  const stream = await ask({ kind: 'yt-stream', videoId: 'dQw4w9WgXcQ' })
  check('yt-stream', /^https:\/\/rr1---sn-test\.googlevideo\.com\/videoplayback\?expire=\d+&id=dQw4w9WgXcQ$/.test(stream.value?.url ?? '') && stream.value?.expire > Date.now(), JSON.stringify(stream))
  const bad = await ask({ kind: 'yt-stream', videoId: '../../etc' })
  check('bad-id-refused', !!bad.error, JSON.stringify(bad))
  window.postMessage({ yc: 'page', kind: 'presence', track: { title: 'Selftest track', artist: 'YouCloud', album: 'Desktop', artwork: '', playing: true, duration: 200, position: 10 } }, location.origin)
  // Discord's side is checked by the runner; give the helper time to tell it.
  await new Promise((r) => setTimeout(r, 3000))
  await window.__TAURI_INTERNALS__.invoke('selftest_done', { ok: Object.values(results).every((r) => r.pass), results })
})()
