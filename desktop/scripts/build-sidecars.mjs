// YouCloud Helper (web/helper) built as the desktop app's sidecar: one binary per target, named
// youcloud-helper-<target triple> as Tauri's bundle.externalBin expects (src-tauri/binaries/).
// `node build-sidecars.mjs [--target <triple>]... [--out <dir>]`; without --target, this machine's.
// Go from GO, else on PATH.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))

export const triples = {
  'x86_64-unknown-linux-gnu': { goos: 'linux', goarch: 'amd64', ext: '' },
  'aarch64-unknown-linux-gnu': { goos: 'linux', goarch: 'arm64', ext: '' },
  'x86_64-pc-windows-msvc': { goos: 'windows', goarch: 'amd64', ext: '.exe' },
  'aarch64-apple-darwin': { goos: 'darwin', goarch: 'arm64', ext: '' },
  'x86_64-apple-darwin': { goos: 'darwin', goarch: 'amd64', ext: '' },
  // Tauri's universal Mac build wants one sidecar for both processors: lipo of the two (on a Mac).
  'universal-apple-darwin': { slices: ['aarch64-apple-darwin', 'x86_64-apple-darwin'], ext: '' },
}

export function hostTriple() {
  const arch = { x64: 'x86_64', arm64: 'aarch64' }[process.arch]
  const rest = { linux: 'unknown-linux-gnu', win32: 'pc-windows-msvc', darwin: 'apple-darwin' }[process.platform]
  const triple = `${arch}-${rest}`
  if (!triples[triple]) throw new Error(`no sidecar target for ${process.platform}/${process.arch}`)
  return triple
}

export function build(triple, out) {
  const t = triples[triple]
  if (!t) throw new Error(`unknown target ${triple}`)
  fs.mkdirSync(out, { recursive: true })
  const file = path.join(out, `youcloud-helper-${triple}${t.ext}`)
  if (t.slices) {
    const parts = t.slices.map((s) => build(s, out))
    execFileSync('lipo', ['-create', '-output', file, ...parts], { stdio: 'inherit' })
    return file
  }
  execFileSync(process.env.GO ?? 'go', ['build', '-trimpath', '-buildvcs=false', '-ldflags=-s -w', '-o', file, '.'], {
    cwd: path.resolve(here, '../../web/helper'),
    env: { ...process.env, CGO_ENABLED: '0', GOOS: t.goos, GOARCH: t.goarch },
    stdio: ['ignore', 'inherit', 'inherit'],
  })
  return file
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const args = process.argv.slice(2)
  const targets = args.flatMap((a, i) => (a === '--target' ? [args[i + 1]] : []))
  const out = args.includes('--out') ? args[args.indexOf('--out') + 1] : path.resolve(here, '../src-tauri/binaries')
  for (const t of targets.length ? targets : [hostTriple()]) console.log(build(t, out))
}
