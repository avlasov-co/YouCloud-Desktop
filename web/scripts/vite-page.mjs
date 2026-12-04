// A vite dev server for the browser tests, with the page compiled before the test starts looking.
//
// A cold dev server compiles a route when it is first requested, and on a slow runner that takes
// longer than the test's own wait: the Sound card test failed on Windows with the locator already
// resolved as visible, because the page was still being built while the 30 s wait ran out. Warming
// the entry and the pages the tests navigate to takes the compile out of the race, so a timeout
// means a broken page rather than a slow first build.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { createServer } from 'vite'

export async function startPageServer({
  root = fileURLToPath(new URL('..', import.meta.url)),
  warm = ['./src/main.ts', './src/App.svelte', './src/pages/Settings.svelte', './src/lib/state.svelte.ts'],
} = {}) {
  const server = await createServer({
    configFile: false,
    root,
    plugins: [svelte()],
    logLevel: 'error',
    server: { host: '127.0.0.1', port: 0 },
  })
  await server.listen()
  const address = server.httpServer.address()
  assert.ok(address && typeof address === 'object')
  for (const path of warm) await server.warmupRequest(path)
  return { server, origin: `http://127.0.0.1:${address.port}` }
}
