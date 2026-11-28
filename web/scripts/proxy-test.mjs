import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

// The Worker's proxy against the shared conformance cases (worker/proxy-cases.json). The desktop
// app's Rust relay runs the same file, so the two can't drift apart.
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8')
const compiled = ts.transpileModule(read('../worker/proxy.ts'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText
const services = JSON.parse(read('../worker/services.json'))
const exports = {}
vm.runInNewContext(compiled, {
  exports,
  require: (id) => {
    if (id === './services.json') return services
    throw new Error(`unexpected import ${id}`)
  },
  Request, Response, Headers, URL, fetch, TypeError, JSON,
})
const { proxy } = exports
assert.equal(typeof proxy, 'function', 'proxy.ts exports proxy()')

const cases = JSON.parse(read('../worker/proxy-cases.json'))
for (const c of cases) {
  const calls = []
  const answers = [...c.upstream]
  const fetcher = async (url, init) => {
    calls.push({ url: String(url), headers: new Headers(init?.headers) })
    const a = answers.shift()
    if (!a) throw new Error(`${c.name}: unexpected upstream call ${url}`)
    if (a.throws) throw new TypeError('fetch failed')
    return new Response(a.body || null, { status: a.status, headers: a.headers })
  }
  const req = new Request(c.request.url, { method: c.request.method, headers: c.request.headers })
  const res = await proxy(req, new URL(c.request.url), { ...c.options, fetcher })
  const e = c.expect
  assert.equal(res.status, e.status, `${c.name}: status`)
  for (const [k, v] of Object.entries(e.headers ?? {})) assert.equal(res.headers.get(k), v, `${c.name}: response header ${k}`)
  for (const k of e.absentHeaders ?? []) assert.equal(res.headers.get(k), null, `${c.name}: response header ${k} absent`)
  if (e.body !== undefined) assert.equal(await res.text(), e.body, `${c.name}: body`)
  assert.equal(calls.length, e.calls.length, `${c.name}: upstream calls ${calls.map((x) => x.url).join(', ')}`)
  e.calls.forEach((want, i) => {
    assert.equal(calls[i].url, want.url, `${c.name}: call ${i} url`)
    for (const [k, v] of Object.entries(want.headers ?? {})) assert.equal(calls[i].headers.get(k), v, `${c.name}: call ${i} header ${k}`)
    for (const k of want.absentHeaders ?? []) assert.equal(calls[i].headers.get(k), null, `${c.name}: call ${i} header ${k} absent`)
  })
}
console.log(`Proxy conformance: ${cases.length} cases passed`)
