// YouTube's sound and the Discord status through the Go helper as the app's sidecar: builds the
// helper (GO=… to pick a Go), gives it a stand-in yt-dlp and Discord, runs selftest/ytstream.js in
// the app, and checks what Discord was told. YouTube and the real Discord are never touched.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const desktop = path.resolve(here, '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yc-ytstream-'))
const win = process.platform === 'win32'

// An installed app (YOUCLOUD_APP) uses the helper bundled beside it: none is built or named then.
const installed = !!process.env.YOUCLOUD_APP && !process.env.YOUCLOUD_HELPER_BIN
const helper = process.env.YOUCLOUD_HELPER_BIN ?? path.join(tmp, win ? 'youcloud-helper.exe' : 'youcloud-helper')
if (!process.env.YOUCLOUD_HELPER_BIN && !installed) {
  execFileSync(process.env.GO ?? 'go', ['build', '-o', helper, '.'], { cwd: path.resolve(desktop, '../web/helper'), stdio: 'inherit', env: { ...process.env, CGO_ENABLED: '0' } })
}

const fakeJs = path.join(tmp, 'fake-ytdlp.mjs')
fs.writeFileSync(fakeJs, `const id = new URL(process.argv.at(-1)).searchParams.get('v')
console.log(JSON.stringify({ url: 'https://rr1---sn-test.googlevideo.com/videoplayback?expire=' + (Math.floor(Date.now() / 1000) + 21600) + '&id=' + id }))
`)
const fakeYtdlp = path.join(tmp, win ? 'fake-yt-dlp.cmd' : 'fake-yt-dlp')
fs.writeFileSync(fakeYtdlp, win ? `@"${process.execPath}" "${fakeJs}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${fakeJs}" "$@"\n`, { mode: 0o755 })

const PIPE = win ? `\\\\?\\pipe\\youcloud-desktop-test-${process.pid}` : path.join(tmp, 'discord-ipc-test')
const activities = []
let handshake = null
const frame = (op, data) => {
  const json = Buffer.from(JSON.stringify(data))
  const head = Buffer.alloc(8)
  head.writeUInt32LE(op, 0)
  head.writeUInt32LE(json.length, 4)
  return Buffer.concat([head, json])
}
const discord = net.createServer((s) => {
  let buf = Buffer.alloc(0)
  s.on('data', (d) => {
    buf = Buffer.concat([buf, d])
    while (buf.length >= 8) {
      const op = buf.readUInt32LE(0)
      const len = buf.readUInt32LE(4)
      if (buf.length < 8 + len) break
      const msg = JSON.parse(buf.subarray(8, 8 + len).toString('utf8'))
      buf = buf.subarray(8 + len)
      if (op === 0) {
        handshake = msg
        s.write(frame(1, { cmd: 'DISPATCH', evt: 'READY', data: { v: 1 } }))
      } else if (msg.cmd === 'SET_ACTIVITY') {
        activities.push(msg.args.activity ?? null)
        s.write(frame(1, { cmd: 'SET_ACTIVITY', data: msg.args.activity ?? null, nonce: msg.nonce }))
      }
    }
  })
  s.on('error', () => {})
})
await new Promise((r) => discord.listen(PIPE, r))

// Not spawnSync: the stand-in Discord lives in this process's event loop and must keep answering.
// Windows cannot run a shell script by naming it — spawning one answers EFTYPE — so there the
// script's own interpreter is named instead. Git for Windows ships both, and the CI step runs in
// bash anyway; neither is assumed to be there, because a missing one is worth saying out loud.
const selftest = path.join(here, 'selftest.sh')
const sh = (() => {
  if (!win) return null
  for (const name of ['sh', 'bash']) {
    try {
      execFileSync('where', [name], { stdio: 'ignore' })
      return name
    } catch {
      // Not on PATH under this name; the next one, or the message below.
    }
  }
  throw new Error('ytstream-test: no sh or bash on PATH to run selftest.sh with')
})()
const child = spawn(sh ?? selftest, sh ? [selftest, 'ytstream'] : ['ytstream'], {
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    ...(installed ? {} : { YOUCLOUD_HELPER_BIN: helper }),
    YOUCLOUD_HELPER_HOME: path.join(tmp, 'home'),
    YOUCLOUD_YTDLP: fakeYtdlp,
    YOUCLOUD_JS_RUNTIME: 'node:' + process.execPath,
    YOUCLOUD_DISCORD_PIPE: PIPE,
    YOUCLOUD_DISCORD_APP_ID: '1234567890',
  },
})
let out = ''
child.stdout.on('data', (d) => (out += d))
child.stderr.on('data', (d) => (out += d))
const timer = setTimeout(() => child.kill(), 240000)
const status = await new Promise((r) => child.on('close', r))
clearTimeout(timer)
discord.close()
const run = { status }
for (const line of out.split('\n')) if (/^(PASS|FAIL) /.test(line)) console.log(line)
assert.equal(run.status, 0, 'the self-test in the app passed')
assert.equal(handshake?.client_id, '1234567890', 'the helper introduced itself to Discord')
const act = activities.findLast((a) => a?.details === 'Selftest track')
assert.ok(act, `Discord was told what plays: ${JSON.stringify(activities)}`)
console.log('PASS discord-presence —', JSON.stringify(act).slice(0, 120))
