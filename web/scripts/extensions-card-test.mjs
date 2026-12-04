import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { launchChromium } from './browser.mjs'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { createServer } from 'vite'

// The Spicetify card in a real browser, talking to a stand-in app over the same bridge the desktop
// app uses: what is installed, what could not run, and what the marketplace returned. Only a browser
// checks that the card is wired to the calls at all, and that an extension really lands in the page.

const server = await createServer({
  configFile: false,
  root: fileURLToPath(new URL('..', import.meta.url)),
  plugins: [svelte()],
  logLevel: 'error',
  server: { host: '127.0.0.1', port: 0 },
})
let browser
try {
  await server.listen()
  const address = server.httpServer.address()
  assert.ok(address && typeof address === 'object')
  browser = await launchChromium()
  if (!browser) {
    console.log('Extensions card: skipped — no Chromium found (set CHROMIUM to a browser to run it)')
    process.exit(0)
  }
  const page = await browser.newPage({ viewport: { width: 1500, height: 1200 }, reducedMotion: 'reduce' })
  await page.route('**/x/**', (route) => route.fulfill({ status: 503, body: 'No live service calls in this test' }))
  await page.addInitScript(() => {
    localStorage.setItem('yc.lang', 'ru')
    // The app marks its own webview before the page runs, and the card is only offered in the app.
    // An init script runs before document.documentElement exists, so it waits for it to appear.
    const mark = () => {
      if (document.documentElement) document.documentElement.dataset.host = 'desktop'
      else new MutationObserver(() => mark()).observe(document, { childList: true })
    }
    mark()
  })

  // The app's side of the bridge, in the page: it answers the six sp-ext calls the way the Rust
  // side does, including the split between the inventory and the sources.
  await page.addInitScript(() => {
    const BASE = 'http://127.0.0.1:5555/' + 'ab'.repeat(32)
    const installed = [
      { folder: 'good', name: 'Good', description: 'работает', main: 'main.js', enabled: true, problem: null, mainSource: 'window.__ycRan = true' },
      { folder: 'styled', name: 'Styled', description: 'только стили', usercss: 'usercss.css', enabled: true, problem: null, cssSource: 'body{--yc-styled:1}' },
      { folder: 'dom-bound', name: 'DOM bound', description: 'для Spotify', main: 'main.js', enabled: true, problem: null, mainSource: 'document.querySelector(".main-view-container")' },
      { folder: 'broken', name: 'Broken', description: '', enabled: true, problem: 'usercss.css is named by the manifest but is not in the folder' },
      { folder: 'off', name: 'Switched off', description: '', enabled: false, problem: null, mainSource: 'window.__ycOff = true' },
    ]
    const strip = ({ mainSource, cssSource, ...rest }) => rest
    window.__ycCalls = []
    window.addEventListener('message', (event) => {
      const data = event.data
      if (!data || data.yc !== 'page') return
      if (data.kind === 'ping') {
        // The app on a runner that is still starting answers the handshake late. It used to be
        // waited for only a moment, and the missed answer was remembered for the whole page, so the
        // card never asked anything at all. Held up past that moment, this reproduces it.
        setTimeout(() => {
          window.postMessage({ yc: 'ext', kind: 'hello', version: '0.13.0', host: 'desktop', capabilities: ['sc-page-writes', 'sp-login'], proxyBase: BASE }, location.origin)
        }, 900)
        return
      }
      if (data.kind !== 'call' || !String(data.name).startsWith('sp-ext')) return
      window.__ycCalls.push(data.name)
      let value = { ok: true }
      if (data.name === 'sp-ext-list') value = { items: installed.map(strip), dir: '/tmp/yc/extensions' }
      if (data.name === 'sp-ext-enabled') value = installed.filter((i) => i.enabled && !i.problem).map((i) => ({ ...i }))
      if (data.name === 'sp-ext-toggle') {
        for (const i of installed) if (i.folder === data.args.folder) i.enabled = data.args.enabled
      }
      if (data.name === 'sp-ext-remove') installed.splice(installed.findIndex((i) => i.folder === data.args.folder), 1)
      if (data.name === 'sp-ext-browse') value = { items: [{ repo: 'spicetify/shadowify', name: 'Shadowify', description: 'убирает паузу', stars: 900 }], total: 1 }
      if (data.name === 'sp-ext-install') value = { folder: String(data.args.repo).split('/')[1] }
      window.postMessage({ yc: 'ext', kind: 'response', id: data.id, value }, location.origin)
    })
  })

  await page.goto(`http://127.0.0.1:${address.port}/#/settings`)
  await page.waitForSelector('text=Расширения Spicetify', { timeout: 30_000 })

  // The card asks, and shows what the app said. The heading appears before the bridge has finished
  // its handshake, so the calls are waited for rather than read once: on a runner slower than this
  // machine the read used to land first and the card looked never to have asked at all. The calls
  // seen are said out loud on failure, because "it did not ask" is not actionable on its own.
  const asked = async () => await page.evaluate(() => [...window.__ycCalls])
  const wants = ['sp-ext-list', 'sp-ext-enabled']
  let calls = await asked()
  for (let waited = 0; !wants.every((w) => calls.includes(w)) && waited < 30_000; waited += 250) {
    await new Promise((done) => setTimeout(done, 250))
    calls = await asked()
  }
  assert.ok(calls.includes('sp-ext-list'), `the card asks what is installed (it sent: ${calls.join(', ') || 'nothing'})`)
  assert.ok(calls.includes('sp-ext-enabled'), `and asks for the sources it needs to run them (it sent: ${calls.join(', ')})`)

  // An extension that uses what exists here actually ran, in the page.
  assert.equal(await page.evaluate(() => window.__ycRan), true, 'a working extension runs on load')
  assert.equal(await page.evaluate(() => window.__ycOff), undefined, 'a switched-off extension does not')
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).getPropertyValue('--yc-styled').trim()), '1', 'a stylesheet extension lands in the page')

  // The ones that could not run are named rather than hidden.
  const card = page.locator('section').filter({ hasText: 'Расширения Spicetify' }).first()
  await card.scrollIntoViewIfNeeded()
  assert.ok(await card.locator('.bad').first().isVisible(), 'a reason is shown')
  const bad = await card.locator('.bad').allInnerTexts()
  assert.ok(bad.some((t) => /document\.querySelector|Spicetify\./.test(t)), 'the DOM-bound one names what it reached for')
  assert.ok(bad.some((t) => /manifest/.test(t)), 'a manifest naming a missing file says so')
  assert.ok((await card.locator('.row').filter({ hasText: 'Good' }).allInnerTexts()).join('').includes('загружено'), 'a working one says it loaded')
  assert.ok(!(await card.locator('.row').filter({ hasText: 'Switched off' }).locator('.bad').count()), 'a switched-off extension is not called broken')

  // Marketplace: search, and the result offers an install.
  await card.locator('input[type=search]').fill('shadow')
  await card.locator('button:has-text("Найти")').click()
  await page.waitForSelector('text=Shadowify', { timeout: 10_000 })
  assert.ok(await card.locator('button:has-text("Установить")').first().isVisible(), 'a result can be installed')

  // Removing takes it out of the list.
  const before = await card.locator('.list .row').count()
  await card.locator('.row').filter({ hasText: 'Good' }).locator('button:has-text("Удалить")').click()
  await page.waitForFunction(() => !document.body.innerText.includes('Good'), null, { timeout: 10_000 })
  assert.ok((await card.locator('.list .row').count()) < before, 'the list shrinks after a removal')

  // The switch is the app's, not the card's: toggling asks and re-reads.
  await card.locator('.row').filter({ hasText: 'Styled' }).locator('input[type=checkbox]').uncheck()
  await page.waitForFunction(() => window.__ycCalls.filter((c) => c === 'sp-ext-toggle').length > 0, null, { timeout: 10_000 })
  assert.ok(await page.evaluate(() => window.__ycCalls.includes('sp-ext-toggle')), 'a switch is sent to the app')
} finally {
  await browser?.close()
  await server.close()
}
console.log('Extensions card: bridge calls, a working extension running, stylesheets, broken reasons, marketplace search, removal and switches passed')
