import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { launchChromium } from './browser.mjs'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { createServer } from 'vite'

// The Sound card in a real browser: the equalizer, the crossfade picker and the sleep timer render,
// answer to a click, and leave the same marks in storage that the modules read back. A unit test can
// check the maths; only a browser checks that the card is wired to it.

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
    console.log('Sound card: skipped — no Chromium found (set CHROMIUM to a browser to run it)')
    process.exit(0)
  }
  const page = await browser.newPage({ viewport: { width: 1500, height: 1100 }, reducedMotion: 'reduce' })
  await page.route('**/x/**', (route) => route.fulfill({ status: 503, body: 'No live service calls in this test' }))
  // The labels are the app's own Russian strings; pinned so the test does not follow the runner's locale.
  await page.addInitScript(() => localStorage.setItem('yc.lang', 'ru'))
  await page.goto(`http://127.0.0.1:${address.port}/#/settings`)
  await page.waitForSelector('text=Эквалайзер', { timeout: 30_000 })

  // Ten bands, each with a slider, and the preset row.
  assert.equal(await page.locator('.bands .band').count(), 10, 'ten bands')
  assert.ok(await page.locator('.bands .slider').first().isVisible(), 'a band has a slider')
  assert.ok(await page.locator('button:has-text("Бас")').first().isVisible(), 'the presets are offered')

  // A preset moves the gains and says so in storage.
  await page.locator('button:has-text("Бас")').first().click()
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('yc.eq')))
  assert.equal(saved.length, 10, 'ten gains are kept')
  assert.ok(saved[0] > 0, 'the bass preset lifts the low bands')
  assert.equal(await page.evaluate(async () => (await import('/src/lib/state.svelte.ts')).equalizerOn.on), true, 'the equalizer reports itself on')

  // Flat again, and it is off: the file plays untouched.
  await page.locator('button:has-text("Ровно")').first().click()
  assert.equal(await page.evaluate(async () => (await import('/src/lib/state.svelte.ts')).equalizerOn.on), false, 'flat is off, not zero gain in a graph')

  // Crossfade: picking a length is kept and read back.
  await page.locator('button:has-text("5 c")').first().click()
  assert.equal(await page.evaluate(() => localStorage.getItem('yc.crossfade')), '5', 'the crossfade length is kept')

  // Sleep timer: setting it shows a countdown with a way out.
  await page.locator('button:has-text("30")').first().click()
  await page.waitForSelector('text=Выключить', { timeout: 5_000 })
  assert.ok(await page.locator('text=осталось').first().isVisible(), 'the timer shows what is left')
  await page.locator('text=Выключить').first().click()
  assert.equal(await page.evaluate(() => localStorage.getItem('yc.sleep')), null, 'turning it off forgets it')
  console.log('Sound card: ten bands, presets, crossfade and sleep timer render and respond in a browser')
} finally {
  await browser?.close()
  await server.close()
}
