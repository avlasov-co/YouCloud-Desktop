// The extension as a zip for the site to hand out (/youcloud-extension.zip): the folder's files at
// the archive's root, deflated, as Chrome takes a zip dropped on chrome://extensions and as
// Windows' «Извлечь всё» unpacks into a folder of its own.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { crc32, deflateRawSync } from 'node:zlib'

export const EXTENSION_ZIP = 'youcloud-extension.zip'

// A fixed date in every entry: the same files give the same archive.
const DOS_TIME = 0
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1

function filesOf(dir: string, root = dir): string[] {
  return readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const path = join(dir, name)
      return statSync(path).isDirectory() ? filesOf(path, root) : [relative(root, path).replaceAll('\\', '/')]
    })
}

export function extensionVersion(dir: string): string {
  return JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')).version
}

/** The dev server's origin, trusted by the unpacked extension in development only. */
const DEV_ORIGIN = 'http://localhost:5190/*'

/**
 * [name]'s bytes as the released extension carries them: without the dev server's origin, which in
 * a listener's browser would hand the bridge (YouTube's signed session, Spotify's token) to whatever
 * happens to listen on localhost:5190. Each cut must find its text, so the two cannot drift apart.
 */
function forRelease(name: string, data: Buffer): Buffer {
  const cut = (text: string, what: string) => {
    if (!text.includes(what)) throw new Error(`extension ${name}: «${what}» not found, update scripts/extension-zip.ts`)
    return text.replace(what, '')
  }
  if (name === 'manifest.json') {
    const manifest = JSON.parse(data.toString('utf8'))
    const drop = (list: string[]) => {
      if (!list.includes(DEV_ORIGIN)) throw new Error(`extension manifest.json: ${DEV_ORIGIN} not found`)
      return list.filter((o) => o !== DEV_ORIGIN)
    }
    manifest.host_permissions = drop(manifest.host_permissions)
    manifest.content_scripts[0].matches = drop(manifest.content_scripts[0].matches)
    return Buffer.from(JSON.stringify(manifest, null, 2) + '\n')
  }
  if (name === 'background.js') {
    let text = data.toString('utf8')
    text = cut(text, `, '${DEV_ORIGIN}'`)
    text = cut(text, `, 'localhost'`)
    return Buffer.from(text)
  }
  return data
}

/** The extension as a zip; [release] (the site's build) leaves the development origin out. */
export function packExtension(dir: string, release = false): Buffer {
  return packZip(
    filesOf(dir).map((name) => {
      const data = readFileSync(join(dir, name))
      return { name, data: release ? forRelease(name, data) : data }
    }),
  )
}

export type ZipEntry = {
  name: string
  data: Buffer
  /** Unix permissions, kept for the Mac's unarchiver: 0o755 makes the file a program it can run. */
  mode?: number
}

export function packZip(entries: ZipEntry[]): Buffer {
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const { name, data, mode } of entries) {
    const packed = deflateRawSync(data, { level: 9 })
    const path = Buffer.from(name, 'utf8')
    const crc = crc32(data)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4) // version needed: 2.0
    local.writeUInt16LE(0x0800, 6) // names in UTF-8
    local.writeUInt16LE(8, 8) // deflate
    local.writeUInt16LE(DOS_TIME, 10)
    local.writeUInt16LE(DOS_DATE, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(packed.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(path.length, 26)
    parts.push(local, path, packed)

    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    // made by: Unix where the entry carries permissions, so they are read at all
    entry.writeUInt16LE(mode === undefined ? 20 : (3 << 8) | 20, 4)
    entry.writeUInt16LE(20, 6) // version needed
    entry.writeUInt16LE(0x0800, 8)
    entry.writeUInt16LE(8, 10)
    entry.writeUInt16LE(DOS_TIME, 12)
    entry.writeUInt16LE(DOS_DATE, 14)
    entry.writeUInt32LE(crc, 16)
    entry.writeUInt32LE(packed.length, 20)
    entry.writeUInt32LE(data.length, 24)
    entry.writeUInt16LE(path.length, 28)
    if (mode !== undefined) entry.writeUInt32LE(((0o100000 | mode) << 16) >>> 0, 38) // a regular file, its permissions
    entry.writeUInt32LE(offset, 42)
    central.push(entry, path)

    offset += local.length + path.length + packed.length
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, directory, end])
}
