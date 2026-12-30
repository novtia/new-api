import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { crc32 as zlibCrc32, deflateRawSync, deflateSync } from 'node:zlib'

const ROOT = import.meta.dir
const DIST = path.join(ROOT, 'dist')
const ICONS = path.join(ROOT, 'icons')

interface ZipEntry {
  name: string
  data: Uint8Array
}

function buildZip(entries: ZipEntry[]): Uint8Array {
  const localParts: Uint8Array[] = []
  const centralParts: Uint8Array[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBytes = new TextEncoder().encode(entry.name.replace(/\\/g, '/'))
    const crc = zlibCrc32(entry.data) >>> 0
    const compressed = new Uint8Array(deflateRawSync(entry.data, { level: 9 }))
    const useStore = compressed.byteLength >= entry.data.byteLength
    const payload = useStore ? entry.data : compressed
    const method = useStore ? 0 : 8

    const local = new Uint8Array(30 + nameBytes.byteLength)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true)
    lv.setUint16(6, 0x0800, true) // UTF-8
    lv.setUint16(8, method, true)
    lv.setUint16(10, 0, true)
    lv.setUint16(12, 0x5421, true)
    lv.setUint32(14, crc, true)
    lv.setUint32(18, payload.byteLength, true)
    lv.setUint32(22, entry.data.byteLength, true)
    lv.setUint16(26, nameBytes.byteLength, true)
    lv.setUint16(28, 0, true)
    local.set(nameBytes, 30)
    localParts.push(local, payload)

    const central = new Uint8Array(46 + nameBytes.byteLength)
    const cv = new DataView(central.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(8, 0x0800, true)
    cv.setUint16(10, method, true)
    cv.setUint16(12, 0, true)
    cv.setUint16(14, 0x5421, true)
    cv.setUint32(16, crc, true)
    cv.setUint32(20, payload.byteLength, true)
    cv.setUint32(24, entry.data.byteLength, true)
    cv.setUint16(28, nameBytes.byteLength, true)
    cv.setUint16(30, 0, true)
    cv.setUint16(32, 0, true)
    cv.setUint16(34, 0, true)
    cv.setUint16(36, 0, true)
    cv.setUint32(38, 0, true)
    cv.setUint32(42, offset, true)
    central.set(nameBytes, 46)
    centralParts.push(central)

    offset += local.byteLength + payload.byteLength
  }

  let centralSize = 0
  for (const part of centralParts) centralSize += part.byteLength
  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(4, 0, true)
  ev.setUint16(6, 0, true)
  ev.setUint16(8, entries.length, true)
  ev.setUint16(10, entries.length, true)
  ev.setUint32(12, centralSize, true)
  ev.setUint32(16, offset, true)
  ev.setUint16(20, 0, true)

  const total = offset + centralSize + eocd.byteLength
  const out = new Uint8Array(total)
  let pos = 0
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, pos)
    pos += part.byteLength
  }
  return out
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new TextEncoder().encode(type)
  const buf = new Uint8Array(12 + data.byteLength)
  const view = new DataView(buf.buffer)
  view.setUint32(0, data.byteLength, false)
  buf.set(typeBytes, 4)
  buf.set(data, 8)
  const crcInput = new Uint8Array(4 + data.byteLength)
  crcInput.set(typeBytes, 0)
  crcInput.set(data, 4)
  view.setUint32(8 + data.byteLength, zlibCrc32(crcInput) >>> 0, false)
  return buf
}

function renderIconPng(size: number): Uint8Array {
  // Minimal archival-ink rounded square with warm paper aperture frame.
  const stride = size * 4 + 1
  const raw = new Uint8Array(stride * size)
  const radius = size * 0.22
  const pad = Math.max(2, Math.round(size * 0.22))
  for (let y = 0; y < size; y += 1) {
    raw[y * stride] = 0
    for (let x = 0; x < size; x += 1) {
      const dx = Math.max(0, Math.max(radius - x - 0.5, x + 0.5 - (size - radius)))
      const dy = Math.max(0, Math.max(radius - y - 0.5, y + 0.5 - (size - radius)))
      const inside = dx * dx + dy * dy <= radius * radius
      const off = y * stride + 1 + x * 4
      if (!inside) {
        raw[off + 3] = 0
        continue
      }
      const inFrame = x >= pad && x < size - pad && y >= pad && y < size - pad
      const border =
        inFrame &&
        (x < pad + Math.max(1, Math.round(size * 0.08)) ||
          x >= size - pad - Math.max(1, Math.round(size * 0.08)) ||
          y < pad + Math.max(1, Math.round(size * 0.08)) ||
          y >= size - pad - Math.max(1, Math.round(size * 0.08)))
      const cx = x - size * 0.62
      const cy = y - size * 0.42
      const dot = cx * cx + cy * cy <= Math.max(1, size * 0.09) ** 2
      if (border || dot) {
        raw[off] = 0xf5
        raw[off + 1] = 0xf3
        raw[off + 2] = 0xc2
        raw[off + 3] = 255
      } else {
        raw[off] = 0x18
        raw[off + 1] = 0x1a
        raw[off + 2] = 0x28
        raw[off + 3] = 255
      }
    }
  }
  const ihdr = new Uint8Array(13)
  const iv = new DataView(ihdr.buffer)
  iv.setUint32(0, size, false)
  iv.setUint32(4, size, false)
  ihdr[8] = 8
  ihdr[9] = 6
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  const idat = pngChunk('IDAT', new Uint8Array(deflateSync(raw, { level: 9 })))
  const iend = pngChunk('IEND', new Uint8Array(0))
  const ihdrChunk = pngChunk('IHDR', ihdr)
  const out = new Uint8Array(sig.byteLength + ihdrChunk.byteLength + idat.byteLength + iend.byteLength)
  let pos = 0
  for (const part of [sig, ihdrChunk, idat, iend]) {
    out.set(part, pos)
    pos += part.byteLength
  }
  return out
}

function sha256Hex(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

async function bundleEntry(entry: string, outDir: string, format: 'esm' | 'iife'): Promise<void> {
  const res = await Bun.build({
    entrypoints: [path.join(ROOT, 'src', entry)],
    outdir: outDir,
    target: 'browser',
    format,
    minify: true,
    sourcemap: 'none',
  })
  if (!res.success) {
    throw new Error(`Bundle failed for ${entry}: ${res.logs.map((l) => l.message).join('\n')}`)
  }
}

async function ensureIcons(): Promise<ZipEntry[]> {
  await mkdir(ICONS, { recursive: true })
  const entries: ZipEntry[] = []
  for (const size of [16, 32, 48, 128]) {
    const iconPath = path.join(ICONS, `icon-${size}.png`)
    let data: Uint8Array
    try {
      data = new Uint8Array(await readFile(iconPath))
    } catch {
      data = renderIconPng(size)
      await writeFile(iconPath, data)
    }
    entries.push({ name: `icons/icon-${size}.png`, data })
  }
  return entries
}

async function main(): Promise<void> {
  const syncFlagIdx = process.argv.indexOf('--sync-dir')
  const syncDir =
    (syncFlagIdx >= 0 ? process.argv[syncFlagIdx + 1] : undefined) ||
    process.env.GALLERY_EXTENSION_DIR ||
    ''

  await rm(DIST, { recursive: true, force: true })
  const stage = path.join(DIST, '_stage')
  await mkdir(stage, { recursive: true })

  await bundleEntry('background.ts', stage, 'esm')
  await bundleEntry('content.ts', stage, 'iife')
  await bundleEntry('popup.ts', stage, 'esm')

  const iconEntries = await ensureIcons()
  const localeEntries: ZipEntry[] = []
  for (const locale of ['zh_CN', 'zh_TW', 'en']) {
    const msgPath = path.join(ROOT, '_locales', locale, 'messages.json')
    localeEntries.push({
      name: `_locales/${locale}/messages.json`,
      data: new Uint8Array(await readFile(msgPath)),
    })
  }
  const commonEntries: ZipEntry[] = [
    { name: 'background.js', data: new Uint8Array(await readFile(path.join(stage, 'background.js'))) },
    { name: 'content.js', data: new Uint8Array(await readFile(path.join(stage, 'content.js'))) },
    { name: 'popup.js', data: new Uint8Array(await readFile(path.join(stage, 'popup.js'))) },
    { name: 'popup.html', data: new Uint8Array(await readFile(path.join(ROOT, 'src', 'popup.html'))) },
    { name: 'popup.css', data: new Uint8Array(await readFile(path.join(ROOT, 'src', 'popup.css'))) },
    { name: 'inspector.css', data: new Uint8Array(await readFile(path.join(ROOT, 'src', 'inspector.css'))) },
    ...iconEntries,
    ...localeEntries,
  ]

  const chromiumManifest = new Uint8Array(await readFile(path.join(ROOT, 'manifest.chromium.json')))
  const firefoxManifest = new Uint8Array(await readFile(path.join(ROOT, 'manifest.firefox.json')))
  const parsedManifest = JSON.parse(new TextDecoder().decode(chromiumManifest)) as { version: string }

  const chromiumZip = buildZip([{ name: 'manifest.json', data: chromiumManifest }, ...commonEntries])
  const firefoxXpi = buildZip([{ name: 'manifest.json', data: firefoxManifest }, ...commonEntries])

  const chromiumOut = path.join(DIST, 'chromium.zip')
  const firefoxOut = path.join(DIST, 'firefox.xpi')
  const metaOut = path.join(DIST, 'meta.json')

  await writeFile(chromiumOut, chromiumZip)
  await writeFile(firefoxOut, firefoxXpi)
  const meta = {
    version: parsedManifest.version,
    built_at: new Date().toISOString(),
    targets: {
      chromium: {
        filename: 'chromium.zip',
        size_bytes: chromiumZip.byteLength,
        sha256: sha256Hex(chromiumZip),
      },
      firefox: {
        filename: 'firefox.xpi',
        size_bytes: firefoxXpi.byteLength,
        sha256: sha256Hex(firefoxXpi),
        signed: false,
      },
    },
  }
  await writeFile(metaOut, JSON.stringify(meta, null, 2) + '\n')
  await rm(stage, { recursive: true, force: true })

  if (syncDir.trim()) {
    const absSync = path.resolve(syncDir.trim())
    await mkdir(absSync, { recursive: true })
    await copyFile(chromiumOut, path.join(absSync, 'chromium.zip'))
    await copyFile(firefoxOut, path.join(absSync, 'firefox.xpi'))
    await copyFile(metaOut, path.join(absSync, 'meta.json'))
    console.log(`Synced extension artifacts to ${absSync}`)
  }

  console.log(`Built chromium.zip (${chromiumZip.byteLength} B) and firefox.xpi (${firefoxXpi.byteLength} B)`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
