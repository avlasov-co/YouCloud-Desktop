// The Spotify wire spike (plan M2): asks Spotify itself what a built-in audio client would need,
// and records what comes back. Nothing here is a guess about the protocol — it is Spotify's answer,
// saved so the native client is written against real responses instead of assumptions.
//
//   node desktop/spike/spotify-wire.mjs [--track <spotify track id>] [--out <file>]
//
// Without credentials it proves the anonymous spine (bundle, TOTP, access token, client-token) and
// probes the audio endpoints to see which of them answer. With YOUCLOUD_SP_DC set (the listener's
// own sp_dc cookie, the same one Settings already stores) it also probes the key endpoints that
// need a signed-in user.
//
// Secrets are never written out: tokens are recorded as a length and a short prefix only.

import { createHmac } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import fs from 'node:fs'
import path from 'node:path'

const SITE = 'https://open.spotify.com/'
const CLIENTTOKEN_URL = 'https://clienttoken.spotify.com/v1/clienttoken'
const SPCLIENT = 'https://spclient.wg.spotify.com/'
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15'

const argv = process.argv.slice(2)
const arg = (name, dflt) => {
  const i = argv.indexOf('--' + name)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt
}
const TRACK = arg('track', '0V3wPSX9ygBnCm8psDIegu')
const OUT = arg('out', path.join(path.dirname(new URL(import.meta.url).pathname), `spotify-wire-${process.platform}.json`))

const report = { at: new Date().toISOString(), checks: {}, notes: [] }
const record = (name, pass, detail, extra = {}) => {
  report.checks[name] = { pass, detail, ...extra }
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name} — ${detail}`)
}
const note = (s) => {
  report.notes.push(s)
  console.log(`     ${s}`)
}
/** Never log a secret: a shape is enough to build against. */
const shape = (t) => `${t.length} chars starting ${t.slice(0, 8)}`

const get = async (url, headers = {}) => {
  const res = await fetch(url, { headers: { 'user-agent': UA, ...headers }, redirect: 'manual' })
  const text = await res.text()
  return { status: res.status, text, headers: Object.fromEntries(res.headers) }
}
const post = async (url, body, headers = {}) => {
  const res = await fetch(url, { method: 'POST', body: JSON.stringify(body), headers: { 'user-agent': UA, 'content-type': 'application/json', ...headers }, redirect: 'manual' })
  const text = await res.text()
  return { status: res.status, text, headers: Object.fromEntries(res.headers) }
}

// --------------------------------------------------------------------- the web-player bundle + TOTP
// The same scrape the site already does (spotify.ts): build version, TOTP secret and version, and
// the Pathfinder operation hashes. The TOTP is what /api/token accepts, so without it there is no
// access token and nothing else can be asked.
const unescapeJs = (raw) =>
  raw.replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|u\{[0-9a-fA-F]+\}|.)/g, (_, esc) => {
    if (esc === 'n') return '\n'
    if (esc.startsWith('x')) return String.fromCharCode(parseInt(esc.slice(1), 16))
    if (esc.startsWith('u{')) return String.fromCodePoint(parseInt(esc.slice(2, -1), 16))
    if (esc.startsWith('u')) return String.fromCharCode(parseInt(esc.slice(1), 16))
    return esc
  })

const scrapeBundle = async () => {
  const html = (await get(SITE)).text
  const cdnRaw = html.match(/<script[^>]+id="__CDN_FILE_URLS__"[^>]*>([\s\S]*?)<\/script>/)?.[1]
  const cdn = cdnRaw ? JSON.parse(Buffer.from(cdnRaw, 'base64').toString('utf8')) : {}
  const mainUrl =
    cdn['build/web-player/web-player.js'] ?? [...html.matchAll(/<script[^>]+src=["']([^"']*web-player\.[a-f0-9]+\.js)["']/g)].map((m) => m[1])[0]
  if (!mainUrl) throw new Error('no web-player.js url in the page')
  const js = (await get(mainUrl)).text
  const idx = js.indexOf('e.charCodeAt(0)^t%33+9')
  if (idx < 0) throw new Error('TOTP secret marker not in web-player.js (Spotify changed its bundle)')
  const m = js.slice(Math.max(0, idx - 500), idx).match(/\{secret:(['"`])((?:\\.|(?!\1).)+)\1,version:(\d+)\}/)
  if (!m) throw new Error('TOTP secret not found near the marker')
  const secret = unescapeJs(m[2])
  const xored = [...secret].map((ch, i) => String(ch.charCodeAt(0) ^ ((i % 33) + 9))).join('')
  return {
    // The build version is a literal in some builds and a variable in others; the site falls back
    // to a known one, and so does the spike — client-token refuses an empty version.
    buildVersion: js.match(/buildVersion["']?\s*[:=]\s*["']([^"']+)["']/)?.[1] || '1.2.84.0',
    totpVer: m[3],
    totpSecret: Buffer.from(xored, 'utf8'),
    mainUrl,
    cdnUrls: Object.values(cdn).filter((u) => typeof u === 'string' && u.endsWith('.js')),
    jsLength: js.length,
  }
}

const totp = (secret, ms) => {
  const counter = Math.floor(ms / 1000 / 30)
  const buf = Buffer.alloc(8)
  buf.writeBigUInt64BE(BigInt(counter))
  const hmac = createHmac('sha1', secret).update(buf).digest()
  const off = hmac[hmac.length - 1] & 0x0f
  const code = ((hmac[off] & 0x7f) << 24) | (hmac[off + 1] << 16) | (hmac[off + 2] << 8) | hmac[off + 3]
  return String(code % 1_000_000).padStart(6, '0')
}

// ------------------------------------------------------------------------------- the anonymous spine
let bundle
try {
  bundle = await scrapeBundle()
  record('bundle', true, `build ${bundle.buildVersion}, totpVer ${bundle.totpVer}`, { buildVersion: bundle.buildVersion, totpVer: bundle.totpVer, scriptBytes: bundle.jsLength })
} catch (e) {
  record('bundle', false, String(e.message ?? e))
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2))
  process.exit(1)
}

let serverMs = Date.now()
const st = await get(`${SITE}api/server-time`)
if (st.status === 200 && /"serverTime"/.test(st.text)) serverMs = Number(JSON.parse(st.text).serverTime) * 1000
record('server-time', st.status === 200, `HTTP ${st.status}, clock skew ${Date.now() - serverMs} ms`)

const tokParams = new URLSearchParams({
  reason: 'init',
  productType: 'web-player',
  totp: totp(bundle.totpSecret, Date.now()),
  totpServer: totp(bundle.totpSecret, serverMs),
  totpVer: bundle.totpVer,
})
const tokRes = await get(`${SITE}api/token?${tokParams}`)
let accessToken = ''
let clientId = ''
try {
  const j = JSON.parse(tokRes.text)
  accessToken = j.accessToken ?? ''
  clientId = j.clientId ?? ''
  record('api-token-anonymous', !!accessToken, accessToken ? `access token ${shape(accessToken)}, anonymous=${!!j.isAnonymous}` : `no token: HTTP ${tokRes.status} ${tokRes.text.slice(0, 120)}`, accessToken ? { token: shape(accessToken), clientId } : {})
} catch {
  record('api-token-anonymous', false, `HTTP ${tokRes.status}, not JSON: ${tokRes.text.slice(0, 120)}`)
}

const deviceId = 'spike-' + Math.random().toString(16).slice(2, 12)
// Without an accept header the endpoint answers 200 with an empty body, which reads as a
// failure and is not one.
const ctRes = await post(
  CLIENTTOKEN_URL,
  {
    client_data: {
      client_version: bundle.buildVersion,
      client_id: clientId,
      js_sdk_data: { device_brand: 'unknown', device_model: 'unknown', os: 'windows', os_version: 'NT 10.0', device_id: deviceId, device_type: 'computer' },
    },
  },
  { accept: 'application/json' },
)
let clientToken = ''
try {
  clientToken = JSON.parse(ctRes.text)?.granted_token?.token ?? ''
  record('client-token', !!clientToken, clientToken ? `client-token ${shape(clientToken)}` : `HTTP ${ctRes.status} ${ctRes.text.slice(0, 120)}`, clientToken ? { token: shape(clientToken) } : {})
} catch {
  record('client-token', false, `HTTP ${ctRes.status}, not JSON`)
}

// ------------------------------------------------------------------ what an audio client must reach
// The routes a librespot-style client needs: metadata, then a key per track, then a host to pull
// encrypted audio from. Each is probed with a valid anonymous session, so a 401/403 would mean
// "needs the listener's account" while a 404 means the route itself is gone. A known-good spclient
// route (inspiredby-mix) is probed too, so a 404 everywhere cannot be blamed on the credentials.
const auth = { authorization: `Bearer ${accessToken}`, 'client-token': clientToken, accept: 'application/json' }
const probes = [
  ['spclient-known-good', `inspiredby-mix/v2/seed_to_playlist/spotify:track:${TRACK}?response-format=json`, 'a spclient route the app already uses: proves the session works'],
  ['metadata-track', `metadata/4/track/${TRACK}`, 'track metadata: the gid and the file list'],
  ['audio-credentials', 'audio-credentials/v1/get?access_token=', 'the credential a stream needs'],
  ['keymaster-getkey', `keymaster/v1/getkey?assetUri=spotify:track:${TRACK}&formatType=OGG_VORBIS_96`, 'the old per-track key route'],
  ['keymaster-multi', `clientkeymgmt/v1/keymaster/keys/multi_get?assetUris=spotify:track:${TRACK}`, 'the batch key route'],
  ['track-to-host', `track-to-host/v1/track/${TRACK}`, 'which host holds the audio'],
]
for (const [name, url, what] of probes) {
  if (!accessToken || !clientToken) {
    record(name, false, 'skipped: no session')
    continue
  }
  const r = await get(SPCLIENT + url, auth)
  const keys = /^application\/json/.test(r.headers['content-type'] ?? '') ? Object.keys(JSON.parse(r.text || 'null') ?? {}).slice(0, 8) : []
  const ok = r.status < 400
  record(name, ok, `HTTP ${r.status} for ${what}${keys.length ? `, keys: ${keys.join(',')}` : ''}`, { status: r.status, keys })
}

// The legacy desktop protocol (what librespot speaks): a TCP AP server plus a key host. These hosts
// are looked up rather than called, because their absence is the answer.
for (const [name, host] of [['ap-server-gs', 'gs.spotify.com'], ['keymaster-host', 'keymaster.spotify.com'], ['mediaserver', 'mediaserver.gv.ue2.spotify.com'], ['audio-host', 'audio-ak.spotify.com']]) {
  const found = await lookup(host).then(() => true, () => false)
  record(`legacy-${name}`, found, found ? `${host} still resolves` : `${host} no longer resolves: the legacy audio path is gone`)
}

// What the web player uses instead of the old AES-CTR path, read out of its own bundle.
try {
  // The player is split across chunks, so the DRM strings and the absence of the old audio strings
  // have to be read across all of them, not just the entry script.
  const all = await Promise.all(bundle.cdnUrls.map((u) => get(u).then((r) => r.text, () => '')))
  const joined = all.join('\n')
  const widevine = /widevine-license/.test(joined) && /pssh_widevine/.test(joined)
  const legacy = /keymaster|file_key|OGG_VORBIS_96|audio-credentials/.test(joined)
  record('webplayer-key-system', widevine, widevine ? 'the web player asks for a Widevine licence (CENC, pssh_widevine): audio is DRM, not AES-CTR' : 'no Widevine reference found', { widevine, legacyAudioStringsInBundle: legacy, scripts: all.length })
  if (widevine && !legacy) note('no keymaster/file_key/format-name strings anywhere in the player: the non-DRM audio path is not hidden, it is absent from the client')
} catch (e) {
  record('webplayer-key-system', false, String(e.message ?? e))
}

// The signed part, when the listener's own cookie is available.
const spDc = process.env.YOUCLOUD_SP_DC
if (spDc) {
  const r = await get(`${SITE}api/token?${tokParams}`, { cookie: `sp_dc=${spDc}` })
  const j = r.status === 200 ? JSON.parse(r.text || '{}') : {}
  record('api-token-signed-in', !!j.accessToken, j.accessToken ? `signed-in token ${shape(j.accessToken)}, anonymous=${!!j.isAnonymous}` : `HTTP ${r.status}`)
  // The native client probe (src-tauri/examples/sp_probe.rs) takes this token through a file so it
  // never appears in argv or in the report. 0600: it is the listener's own session.
  if (j.accessToken && process.env.YOUCLOUD_SP_TOKEN_OUT) {
    fs.writeFileSync(process.env.YOUCLOUD_SP_TOKEN_OUT, j.accessToken, { mode: 0o600 })
    note(`wrote a signed-in access token to ${process.env.YOUCLOUD_SP_TOKEN_OUT} for the native probe`)
  }
} else {
  note('YOUCLOUD_SP_DC not set: the signed-in probes were skipped. Set it to the sp_dc cookie from Settings to capture the key endpoints.')
}

fs.writeFileSync(OUT, JSON.stringify(report, null, 2))
const failed = Object.entries(report.checks).filter(([, v]) => !v.pass).map(([k]) => k)
console.log(`\nwrote ${OUT}`)
console.log(failed.length ? `unmet: ${failed.join(', ')}` : 'every check passed')
