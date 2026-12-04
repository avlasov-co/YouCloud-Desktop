// Where to find a Chromium for the tests that need a real engine (Web Audio, a rendered page).
//
// `playwright-core` ships no browser, and the revision it pins is not necessarily what a machine
// has, so the answer is a search rather than a constant: $CHROMIUM, then the browser Playwright
// would use if one is installed, then any Chromium in the Playwright cache, then the system Chrome.
// Every test imports this instead of hardcoding a path, so CI gets whatever it installed and a
// developer gets whatever they already have.
import { existsSync, readdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright-core'

function candidates() {
  const cache = path.join(process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright'))
  const out = []
  if (process.platform !== 'darwin') {
    // The Linux and Windows caches sit next to the project on CI, and in ~/.cache elsewhere.
    out.push(path.join(os.homedir(), '.cache', 'ms-playwright'))
    out.push(path.join(process.cwd(), 'node_modules', 'playwright-core', '.local-browsers'))
  }
  const dirs = [...new Set([cache, ...out])].filter((d) => existsSync(d))
  for (const dir of dirs) {
    for (const entry of readdirSync(dir)) {
      if (!entry.startsWith('chromium-')) continue
      for (const leaf of [
        path.join(dir, entry, 'chrome-linux', 'chrome'),
        path.join(dir, entry, 'chrome-linux64', 'chrome'),
        path.join(dir, entry, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
        path.join(dir, entry, 'chrome-win', 'chrome.exe'),
        path.join(dir, entry, 'chrome-win64', 'chrome.exe'),
        path.join(dir, entry, 'chrome-headless-shell-win', 'chrome-headless-shell.exe'),
      ]) {
        if (existsSync(leaf)) out.push(leaf)
      }
      // macOS keeps the executable inside a named bundle, two levels below the revision folder.
      for (const sub of readdirSync(path.join(dir, entry)).filter((d) => d.startsWith('chrome-'))) {
        const app = path.join(dir, entry, sub, 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing')
        if (existsSync(app)) out.push(app)
      }
    }
  }
  for (const app of [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ]) {
    if (existsSync(app)) out.push(app)
  }
  for (const exe of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) {
    if (existsSync(exe)) out.push(exe)
  }
  return out
}

/** The executable to launch, or null when nothing usable is installed. */
export function chromiumPath() {
  if (process.env.CHROMIUM) return process.env.CHROMIUM
  try {
    const managed = chromium.executablePath()
    if (existsSync(managed)) return managed
  } catch {
    // No browser installed for this revision; the search below covers the other revisions.
  }
  return candidates()[0] ?? null
}

/** Launch a headless browser, or return null where no browser exists so a test can skip itself. */
export async function launchChromium(options = {}) {
  const executablePath = chromiumPath()
  if (!executablePath) return null
  return chromium.launch({ headless: true, executablePath, ...options })
}
