// Where to find a Chromium for the tests that need a real engine (Web Audio, a rendered page).
//
// `playwright-core` ships no browser, and the revision it pins is not necessarily what a machine
// has, so the answer is a search rather than a constant: $CHROMIUM, then the browser Playwright
// would use if one is installed, then any Chromium in the Playwright cache, then the system Chrome.
// Every test imports this instead of hardcoding a path, so CI gets whatever it installed and a
// developer gets whatever they already have.
import { existsSync, readdirSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright-core'

/** Where a Chromium might be installed, in the order worth looking. */
function cacheDirs() {
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || (process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright')
    : path.join(os.homedir(), '.cache', 'ms-playwright'))
  // The Linux and Windows caches sit next to the project on CI, and in ~/.cache elsewhere.
  const out = [cache, path.join(process.cwd(), 'node_modules', 'playwright-core', '.local-browsers')]
  if (process.platform !== 'darwin') out.push(path.join(os.homedir(), '.cache', 'ms-playwright'))
  return [...new Set(out)].filter((d) => existsSync(d) && statSync(d).isDirectory())
}

/** Executable files only: a cache folder is where to look, never an answer in itself. */
function isFile(p) {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}

function candidates() {
  const out = []
  const dirs = cacheDirs()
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
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ]) {
    if (isFile(app)) out.push(app)
  }
  return out.filter(isFile)
}

/** The executable to launch, or null when nothing usable is installed. */
export function chromiumPath() {
  // Asked for by name, but only used if it is really there: a stale CHROMIUM is a missing browser,
  // and the tests are written to skip on a missing browser rather than to fail on a bad path.
  if (process.env.CHROMIUM) return isFile(process.env.CHROMIUM) ? process.env.CHROMIUM : null
  try {
    const managed = chromium.executablePath()
    if (isFile(managed)) return managed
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
