// The cache that forgets: a page cache that never evicted is the slow leak a listener feels as the
// app's memory climbing over an afternoon, so eviction and "a hit is the newest thing" are the two
// things worth pinning down.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

const src = ts.transpileModule(readFileSync(new URL('../src/lib/lru.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

const out = {}
vm.runInNewContext(src, { module: { exports: out }, exports: out })
const { Lru } = out

const cache = new Lru(3)
for (const k of ['a', 'b', 'c']) cache.set(k, k.toUpperCase())
assert.equal(cache.size, 3, 'a cache at its limit keeps everything')
cache.set('d', 'D')
assert.equal(cache.size, 3, 'a cache over its limit is trimmed back to it')
assert.equal(cache.get('a'), undefined, 'the oldest thing is what went')
assert.equal(cache.get('d'), 'D', 'the newest thing stayed')

// A hit is re-inserted, so what is in use is the last thing to be forgotten.
cache.get('b')
cache.set('e', 'E')
assert.equal(cache.get('b'), 'B', 'a hit buys another turn: what is being used outlives what is not')
assert.equal(cache.get('c'), undefined, 'the thing nobody looked at is the one that went')

cache.clear()
assert.equal(cache.size, 0, 'clearing empties it')
assert.equal(cache.get('e'), undefined)
console.log('LRU: eviction at the limit, a hit buying another turn, clearing passed')
