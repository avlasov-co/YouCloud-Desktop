#!/usr/bin/env node
// Makes the Apple Music developer token YouCloud Desktop signs official Apple Music requests with,
// from your own MusicKit key (Apple Developer Program → Certificates, IDs & Profiles → Keys).
//
//   node desktop/scripts/apple-developer-token.mjs --key AuthKey_XXXXXXXXXX.p8 --key-id XXXXXXXXXX --team-id YYYYYYYYYY [--days 180]
//
// Prints the token. Put it in YOUCLOUD_APPLE_DEVELOPER_TOKEN, or in the file
// `apple-music-developer-token` in the app's config folder. The .p8 key stays with you: it is never
// read by the app and never ships with it. Apple accepts at most 180 days; make a new one after.
import crypto from 'node:crypto'
import fs from 'node:fs'

const MAX_DAYS = 180

function args(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) throw new Error(`unexpected argument: ${a}`)
    out[a.slice(2)] = argv[++i]
  }
  return out
}

try {
  const a = args(process.argv.slice(2))
  for (const need of ['key', 'key-id', 'team-id']) if (!a[need]) throw new Error(`--${need} is required`)
  const days = a.days === undefined ? MAX_DAYS : Number(a.days)
  if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) throw new Error(`--days must be 1..${MAX_DAYS} (Apple refuses longer)`)
  const key = crypto.createPrivateKey(fs.readFileSync(a.key))
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
  const iat = Math.floor(Date.now() / 1000)
  const input = `${b64({ alg: 'ES256', kid: a['key-id'] })}.${b64({ iss: a['team-id'], iat, exp: iat + days * 86400 })}`
  const sig = crypto.sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')
  process.stdout.write(`${input}.${sig}\n`)
} catch (e) {
  process.stderr.write(`apple-developer-token: ${e.message}\n`)
  process.exit(1)
}
