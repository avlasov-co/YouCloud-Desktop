// The helper built as Tauri's sidecar for this machine: named with its target triple, and runnable.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'yc-sidecars-'))
const { triples, hostTriple } = await import(path.join(here, 'build-sidecars.mjs'))
assert.deepEqual(Object.keys(triples).sort(), [
  'aarch64-apple-darwin', 'aarch64-unknown-linux-gnu', 'universal-apple-darwin', 'x86_64-apple-darwin', 'x86_64-pc-windows-msvc', 'x86_64-unknown-linux-gnu',
])
assert.deepEqual(triples['x86_64-pc-windows-msvc'], { goos: 'windows', goarch: 'amd64', ext: '.exe' })
assert.deepEqual(triples['universal-apple-darwin'].slices, ['aarch64-apple-darwin', 'x86_64-apple-darwin'], 'the universal Mac sidecar is both slices')
const host = hostTriple()
execFileSync(process.execPath, [path.join(here, 'build-sidecars.mjs'), '--out', out, '--target', host], { stdio: 'inherit' })
const bin = path.join(out, `youcloud-helper-${host}${triples[host].ext}`)
assert.ok(fs.existsSync(bin), `${bin} built`)
const version = JSON.parse(fs.readFileSync(path.join(here, '../../web/helper/version.json'), 'utf8')).version
assert.equal(execFileSync(bin, ['--version'], { encoding: 'utf8' }).trim(), version)
console.log(`Sidecar: ${path.basename(bin)} runs, version ${version}`)
