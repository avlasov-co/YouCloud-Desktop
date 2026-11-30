// The developer-token script: an ES256 JWT Apple accepts — team as issuer, key id in the header,
// at most 180 days — verifiable with the key's public half.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'apple-developer-token.mjs')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yc-am-key-'))
const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
const keyFile = path.join(dir, 'AuthKey_ABC123DEFG.p8')
fs.writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }))

const jwt = execFileSync(process.execPath, [script, '--key', keyFile, '--key-id', 'ABC123DEFG', '--team-id', 'TEAM123456'], { encoding: 'utf8' }).trim()
const [h, p, s] = jwt.split('.')
const json = (b) => JSON.parse(Buffer.from(b, 'base64url').toString('utf8'))
assert.deepEqual(json(h), { alg: 'ES256', kid: 'ABC123DEFG' })
const claims = json(p)
assert.equal(claims.iss, 'TEAM123456')
assert.equal(claims.exp - claims.iat, 180 * 86400, 'defaults to 180 days')
assert.ok(Math.abs(claims.iat - Date.now() / 1000) < 60)
assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')), 'signature verifies')

const short = execFileSync(process.execPath, [script, '--key', keyFile, '--key-id', 'ABC123DEFG', '--team-id', 'TEAM123456', '--days', '30'], { encoding: 'utf8' }).trim()
const sc = json(short.split('.')[1])
assert.equal(sc.exp - sc.iat, 30 * 86400)
const tooLong = spawnSync(process.execPath, [script, '--key', keyFile, '--key-id', 'ABC123DEFG', '--team-id', 'TEAM123456', '--days', '181'])
assert.notEqual(tooLong.status, 0, 'Apple refuses more than 180 days, so does the script')
console.log('Apple developer token: ES256, kid/iss, 180-day limit passed')
