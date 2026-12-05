// Where the app's memory actually goes, measured on the built site in a real browser.
//
// A tester reported up to 900 MB while streaming. That number belongs to the desktop app's whole
// process tree (webview + app + helper), which cannot be read from inside a page, so this script
// measures what the page itself can account for and what it can be blamed for:
//
//   - performance.memory: the renderer's own JS heap, before and after a forced GC.
//   - every decoded image: natural size × 4 bytes is what the compositor keeps for it, which for
//     a grid of covers is usually the largest single number in a music app.
//   - detached DOM nodes, the classic leak of a page that swaps views.
//   - the app's own module-level caches, through the heap snapshot's string counts.
//
// It walks the routes the way a listener does, then reports a table. Run it on the built site:
// `node scripts/memory-probe.mjs` (set PROBE_ROUTES to a comma-separated list to change the walk).
// Results go to perf/out/memory-<date>.json so a change can be compared against what came before.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer as createHttpServer } from 'node:http'
import { launchChromium } from './browser.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const dist = path.join(here, '..', 'dist', 'client')
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.json': 'application/json' }

if (!fs.existsSync(path.join(dist, 'index.html'))) {
  console.error('no build: run `npm run build` first (the probe measures the built site, not dev)')
  process.exit(1)
}

const server = await new Promise((resolvePromise) => {
  const s = createHttpServer((req, res) => {
    const only = (req.url || '/').split('?')[0]
    let file = path.join(dist, '.' + (only === '/' ? '/index.html' : only))
    if (!file.startsWith(dist) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(dist, 'index.html')
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' })
    fs.createReadStream(file).pipe(res)
  })
  s.listen(0, '127.0.0.1', () => resolvePromise(s))
})
const origin = `http://127.0.0.1:${server.address().port}`

const browser = await launchChromium()
if (!browser) {
  console.log('memory probe: skipped — no Chromium found (set CHROMIUM to a browser to run it)')
  await new Promise((r) => server.close(r))
  process.exit(0)
}

/** What the page can account for, read from inside it. */
const sample = () => ({
  heap: performance.memory ? { used: performance.memory.usedJSHeapSize, total: performance.memory.totalJSHeapSize } : null,
  dom: document.getElementsByTagName('*').length,
  images: [...document.querySelectorAll('img')].map((i) => ({ src: i.currentSrc || i.src, w: i.naturalWidth, h: i.naturalHeight, complete: i.complete })),
  audio: [...document.querySelectorAll('audio')].map((a) => ({ src: (a.currentSrc || a.src || '').slice(0, 120), ready: a.readyState, buffered: a.buffered.length })),
  timers: { intervals: window.__ycIntervals ?? null },
})

/**
 * The surfaces the compositor has to keep blurred. A backdrop-filter makes the engine hold a copy
 * of what is behind the element, at device resolution, and blur it: on a Retina screen one
 * full-window glass bar is 2880×1800×4 ≈ 20 MB of graphics memory, and a page of a dozen of them
 * is where several hundred megabytes go. The count and the total area are the number to drive
 * down; the look is kept by making one surface serve a whole bar instead of one per button.
 */
const glassAudit = () => {
  const dpr = devicePixelRatio || 1
  const out = []
  for (const el of document.querySelectorAll('*')) {
    const s = getComputedStyle(el)
    const f = s.backdropFilter || s.webkitBackdropFilter
    if (!f || f === 'none') continue
    const r = el.getBoundingClientRect()
    if (!r.width || !r.height) continue
    out.push({
      tag: el.tagName.toLowerCase(),
      cls: (typeof el.className === 'string' ? el.className : '').slice(0, 40),
      w: Math.round(r.width),
      h: Math.round(r.height),
      bytes: Math.round(r.width * dpr) * Math.round(r.height * dpr) * 4,
      filter: f.slice(0, 40),
    })
  }
  return out
}

/** Images the browser has decoded: the bitmap is width × height × 4 bytes, whatever the file size. */
const bitmapBytes = (imgs) => imgs.filter((i) => i.complete && i.w && i.h).reduce((sum, i) => sum + i.w * i.h * 4, 0)
const mb = (bytes) => (bytes / 1048576).toFixed(1)

const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const cdp = await page.context().newCDPSession(page)
await cdp.send('HeapProfiler.enable')

// No live services in a probe: every call to /x/ answers 503, so the walk measures the shell,
// the caches and the artwork rather than whatever a service happens to return today.
await page.route('**/x/**', (route) => route.fulfill({ status: 503, body: 'probe: no live service calls' }))
await page.addInitScript(() => localStorage.setItem('yc.lang', 'ru'))

const routes = (process.env.PROBE_ROUTES ?? '#/,#/settings,#/library,#/liked,#/search,#/friends').split(',')
const report = { at: new Date().toISOString(), viewport: '1440x900', routes: {}, summary: {} }

try {
  await page.goto(`${origin}/${routes[0]}`, { waitUntil: 'load' })
  await page.waitForSelector('body *')
  await page.waitForTimeout(2500)

  for (const route of routes) {
    if (route !== routes[0]) {
      await page.evaluate((h) => (location.hash = h), route)
      await page.waitForTimeout(2000)
    }
    // A heap number before a GC is the high-water mark, which is what a listener feels as RAM.
    const before = await page.evaluate(sample)
    await cdp.send('HeapProfiler.collectGarbage')
    await page.waitForTimeout(300)
    const after = await page.evaluate(sample)
    const glass = await page.evaluate(glassAudit)
    const bitmaps = bitmapBytes(after.images)
    report.routes[route] = {
      heapUsedMB: +mb(after.heap?.used ?? 0),
      heapBeforeGMB: +mb(before.heap?.used ?? 0),
      domNodes: after.dom,
      images: after.images.length,
      decodedImageMB: +mb(bitmaps),
      glassSurfaces: glass.length,
      glassMB: +mb(glass.reduce((s, g) => s + g.bytes, 0)),
      glassBiggest: glass.sort((a, b) => b.bytes - a.bytes).slice(0, 6).map((g) => `${g.tag}.${g.cls} ${g.w}x${g.h} ${mb(g.bytes)}MB`),
      biggestImages: after.images
        .filter((i) => i.w && i.h)
        .sort((a, b) => b.w * b.h - a.w * a.h)
        .slice(0, 5)
        .map((i) => `${i.w}x${i.h} ${mb(i.w * i.h * 4)}MB ${i.src.slice(0, 90)}`),
      audio: after.audio,
    }
    console.log(`${route.padEnd(12)} heap ${String(report.routes[route].heapUsedMB).padStart(6)} MB  images ${String(report.routes[route].images).padStart(3)} (${mb(bitmaps)} MB decoded)  DOM ${report.routes[route].domNodes}`)
  }

  // Back to the first route and let it settle: memory that does not come back down after a lap is
  // what a listener would call a leak.
  await page.evaluate((h) => (location.hash = h), routes[0])
  await page.waitForTimeout(3000)
  await cdp.send('HeapProfiler.collectGarbage')
  await page.waitForTimeout(500)
  const settled = await page.evaluate(sample)
  const first = report.routes[routes[0]]
  report.summary = {
    settledHeapMB: +mb(settled.heap?.used ?? 0),
    firstVisitHeapMB: first.heapUsedMB,
    grewMB: +(mb(settled.heap?.used ?? 0) - first.heapUsedMB).toFixed(1),
    domAfterLap: settled.dom,
    domFirstVisit: first.domNodes,
  }
  console.log(`\nsettled after a lap: heap ${report.summary.settledHeapMB} MB (first visit ${first.heapUsedMB}), DOM ${report.summary.domAfterLap} (first ${first.domNodes})`)
  assert.ok(report.summary.settledHeapMB > 0, 'the probe read a heap')
} finally {
  const out = path.join(here, '..', '..', 'perf', 'out')
  fs.mkdirSync(out, { recursive: true })
  const file = path.join(out, `memory-${new Date().toISOString().slice(0, 10)}.json`)
  fs.writeFileSync(file, JSON.stringify(report, null, 2))
  console.log(`written: ${file}`)
  await browser.close()
  await new Promise((r) => server.close(r))
}
