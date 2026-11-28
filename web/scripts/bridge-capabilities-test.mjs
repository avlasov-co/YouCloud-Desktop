import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

// Actual page-side bridge: old hosts must not advertise a write flow they cannot perform.
const source=readFileSync(new URL('../src/lib/extension.ts',import.meta.url),'utf8')
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
const listeners=new Map()
const page={postMessage(){}}
const origin='https://youcloud.inkerror67.workers.dev'
const exports={}
const doc={documentElement:{dataset:{}}}
vm.runInNewContext(compiled,{exports,require:(id)=>{
 if(id.includes('i18n'))return{tr:s=>s}
 if(id.endsWith('manifest.json'))return{version:'0.9.2'}
 if(id.endsWith('version.json'))return{version:'1.1.0'}
 throw new Error(id)
},addEventListener:(type,fn)=>listeners.set(type,fn),window:page,location:{origin},document:doc,setTimeout,clearTimeout,Response,URL,Uint8Array})
function hello(data,source=page,from=origin){listeners.get('message')({source,origin:from,data:{yc:'ext',kind:'hello',...data}})}
hello({version:'0.8.0'})
assert.equal(exports.soundCloudWrites(),false)
assert.equal(exports.spotifySupported(),false)
hello({version:'0.9.2'})
assert.equal(exports.soundCloudWrites(),true,'extension 0.9 implements same-page writes')
assert.equal(exports.spotifySupported(),false)
hello({version:'0.10.0'})
assert.equal(exports.spotifySupported(),true,'extension 0.10.0 supports Spotify auth')
hello({version:'0.10.0',host:'masaki'})
assert.equal(exports.soundCloudWrites(),false,'old Masaki has no page-write operation')
hello({version:'0.11.0',host:'masaki',capabilities:['sc-page-writes']})
assert.equal(exports.soundCloudWrites(),true,'updated Masaki explicitly advertises the same contract')
assert.equal(exports.spotifySupported(),false,'Masaki without sp-login capability does not advertise Spotify auth')
hello({version:'0.12.0',host:'masaki',capabilities:['sc-page-writes','sp-login']})
assert.equal(exports.spotifySupported(),true,'Masaki 0.12.0 advertises sp-login capability')
hello({version:'0.11.0',host:'masaki'})
assert.equal(exports.soundCloudWrites(),false,'a version alone is not a capability declaration')
hello({version:'0.11.0',host:'masaki',capabilities:['sc-page-writes']},{},origin)
assert.equal(exports.soundCloudWrites(),false,'foreign sources cannot advertise a host capability')

// The desktop app: a built-in host like Masaki, with the loopback base the site asks under.
const BASE='http://127.0.0.1:5555/'+'ab'.repeat(32)
hello({version:'0.13.0',host:'desktop',capabilities:['sc-page-writes','sp-login','yt-video','presence'],proxyBase:BASE})
assert.equal(exports.builtIn(),true,'desktop is a built-in host')
assert.equal(exports.soundCloudWrites(),true)
assert.equal(exports.spotifySupported(),true)
assert.equal(exports.mediaRelay(),true)
assert.equal(exports.youtubeReadable(),true)
assert.equal(exports.helperPossible(),false,'desktop needs no helper')
assert.equal(exports.extensionHost(),'desktop')
assert.equal(exports.proxyBase(),BASE)
hello({version:'0.13.0',host:'desktop'})
assert.equal(exports.soundCloudWrites(),false,'desktop without a capability list advertises no writes')
assert.equal(exports.proxyBase(),'','a hello without proxyBase clears it')
hello({version:'0.13.0',host:'desktop',proxyBase:'https://evil.com/x'})
assert.equal(exports.proxyBase(),'','a proxyBase that is not this machine\'s loopback is ignored')
hello({version:'0.13.0',host:'desktop',proxyBase:BASE})
hello({version:'0.13.0',host:'desktop',proxyBase:'http://127.0.0.1:1/'+'cd'.repeat(32)},{},origin)
assert.equal(exports.proxyBase(),BASE,'foreign sources cannot change proxyBase')
assert.equal(doc.documentElement.dataset.host,'desktop')
hello({version:'0.10.0',proxyBase:BASE})
assert.equal(exports.proxyBase(),'','only a hello that names the desktop host gives a proxyBase')
console.log('Bridge capability negotiation: extension, updated/old Masaki, desktop and foreign sources passed')
