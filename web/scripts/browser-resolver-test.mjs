// The Chromium resolver itself: what it answers when a browser is missing, and what it must never
// answer. It failed once in CI by returning a cache *folder* as if it were an executable, which made
// every browser test die on launch instead of skipping as designed.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const web = fileURLToPath(new URL('..', import.meta.url))
const module = path.join(web, 'scripts', 'browser.mjs')

/** What `chromiumPath()` answers in a scrubbed environment, so a machine's own Chrome cannot hide
 *  the answer. Returns the raw JSON the probe printed. */
function probe(env) {
  // A file URL, not a bare path: on Windows a backslashed path is not a valid import specifier.
  const url = pathToFileURL(module).href
  const code = `import {chromiumPath} from ${JSON.stringify(url)}; process.stdout.write(JSON.stringify(chromiumPath()))`
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    cwd: web,
    encoding: 'utf8',
    env: { ...process.env, HOME: mkdtempSync(path.join(os.tmpdir(), 'yc-nohome-')), PLAYWRIGHT_BROWSERS_PATH: '', ...env },
  })
  assert.equal(run.status, 0, `probe failed: ${run.stderr}`)
  return JSON.parse(run.stdout)
}

const isFile = (p) => statSync(p).isFile()

// A Playwright cache that exists but holds no browser — the exact CI shape that broke it. The
// folder used to be offered as the executable, and the launch then failed on a directory.
const emptyCache = mkdtempSync(path.join(os.tmpdir(), 'yc-cache-'))
mkdirSync(path.join(emptyCache, 'chromium-1234'), { recursive: true })
const answer = probe({ PLAYWRIGHT_BROWSERS_PATH: emptyCache })
assert.notEqual(answer, emptyCache, 'the cache folder itself was offered as an executable')
if (answer !== null) assert.ok(isFile(answer), `offered something that is not a file: ${answer}`)

// Nothing installed anywhere: no answer at all, so the browser tests skip instead of failing.
const nowhere = mkdtempSync(path.join(os.tmpdir(), 'yc-none-'))
const bare = probe({ PLAYWRIGHT_BROWSERS_PATH: nowhere, CHROMIUM: path.join(nowhere, 'nope') })
assert.equal(bare, null, 'a missing browser must read as none, not as a path')

// CHROMIUM asked for by a path that is not a browser: the same, since a stale variable means
// "no browser was asked for", and the tests are written to skip on that.
assert.equal(probe({ CHROMIUM: emptyCache }), null, 'a directory in CHROMIUM was used as an executable')

// CHROMIUM asked for a real file: that file, whatever else is installed.
const fake = path.join(nowhere, 'chrome')
writeFileSync(fake, '#!/bin/sh\n')
assert.equal(probe({ CHROMIUM: fake }), fake, 'CHROMIUM was not honoured')

// And whatever the resolver answers on this machine, it is always a file that exists — never a
// folder, never a path that is not there. That is the invariant every caller relies on.
for (const dir of [emptyCache, nowhere, path.join(os.homedir(), '.cache', 'ms-playwright')]) {
  const got = probe({ PLAYWRIGHT_BROWSERS_PATH: dir })
  if (got === null) continue
  assert.ok(existsSync(got), `answered a path that does not exist: ${got}`)
  assert.ok(isFile(got), `answered something that is not a file: ${got}`)
}

console.log('Browser resolver: a missing browser reads as none, a cache folder is never an executable, CHROMIUM honoured passed')
