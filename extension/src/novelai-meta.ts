import type { NovelAICharacter, ParsedNovelAIMeta } from './types'

const PNG_SIG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
const MAX_CHUNK_DATA_BYTES = 1024 * 1024
const MAX_META_TEXT_BYTES = 64 * 1024
const MAX_STEALTH_PAYLOAD_BYTES = 2 * 1024 * 1024
const STEALTH_MAGIC_LEN = 15

const ARTIST_PATTERN = /artist:([^,:\n}]+)/gi
const R18_HINT_REGEX = /\b(nsfw|rating:explicit|explicit|r18|r-18)\b/i

const utf8Decoder = new TextDecoder('utf-8', { fatal: false })
const latin1Decoder = new TextDecoder('iso-8859-1')
const asciiEncoder = new TextEncoder()

export function isPngBytes(data: Uint8Array): boolean {
  if (data.length < 8) return false
  for (let i = 0; i < 8; i += 1) {
    if (data[i] !== PNG_SIG[i]) return false
  }
  return true
}

export function isWebPBytes(data: Uint8Array): boolean {
  return (
    data.length >= 12 &&
    data[0] === 0x52 &&
    data[1] === 0x49 &&
    data[2] === 0x46 &&
    data[3] === 0x46 &&
    data[8] === 0x57 &&
    data[9] === 0x45 &&
    data[10] === 0x42 &&
    data[11] === 0x50
  )
}

function readAscii(data: Uint8Array, start: number, len: number): string {
  return latin1Decoder.decode(data.subarray(start, start + len))
}

function truncateUtf8(s: string, maxBytes: number): string {
  const trimmed = s.trim()
  const encoded = asciiEncoder.encode(trimmed)
  if (encoded.length <= maxBytes) return trimmed
  let cut = maxBytes
  while (cut > 0 && ((encoded[cut] ?? 0) & 0xc0) === 0x80) cut -= 1
  return utf8Decoder.decode(encoded.subarray(0, cut))
}

function findZero(data: Uint8Array, from: number, end: number): number {
  for (let i = from; i < end; i += 1) {
    if (data[i] === 0) return i
  }
  return -1
}

function toExactArrayBuffer(data: Uint8Array): ArrayBuffer {
  if (
    data.buffer instanceof ArrayBuffer &&
    data.byteOffset === 0 &&
    data.byteLength === data.buffer.byteLength
  ) {
    return data.buffer
  }
  return data.slice().buffer
}

async function decompressBounded(
  compressed: Uint8Array,
  format: 'gzip' | 'deflate',
  maxBytes: number
): Promise<Uint8Array | null> {
  if (typeof DecompressionStream === 'undefined') return null
  try {
    const stream = new Blob([toExactArrayBuffer(compressed)]).stream().pipeThrough(new DecompressionStream(format))
    const reader = stream.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        return null
      }
      chunks.push(value)
    }
    if (chunks.length === 1 && chunks[0]) return chunks[0]
    const out = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      out.set(chunk, offset)
      offset += chunk.byteLength
    }
    return out
  } catch {
    return null
  }
}

export async function parsePngTextChunks(data: Uint8Array): Promise<Record<string, string>> {
  const texts: Record<string, string> = {}
  if (data.length < 24 || !isPngBytes(data)) return texts
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  let off = 8
  while (off + 12 <= data.length) {
    const chunkLen = view.getUint32(off, false)
    const chunkType = readAscii(data, off + 4, 4)
    const start = off + 8
    const end = start + chunkLen
    if (chunkLen < 0 || end + 4 > data.length) break
    if (chunkLen <= MAX_CHUNK_DATA_BYTES) {
      if (chunkType === 'tEXt') {
        const sep = findZero(data, start, end)
        if (sep > start) {
          const key = latin1Decoder.decode(data.subarray(start, sep))
          const val = utf8Decoder.decode(data.subarray(sep + 1, end))
          texts[key] = truncateUtf8(val, MAX_META_TEXT_BYTES)
        }
      } else if (chunkType === 'zTXt') {
        const sep = findZero(data, start, end)
        if (sep > start && sep + 1 < end && data[sep + 1] === 0) {
          const key = latin1Decoder.decode(data.subarray(start, sep))
          const inflated = await decompressBounded(data.subarray(sep + 2, end), 'deflate', MAX_META_TEXT_BYTES)
          if (inflated) {
            texts[key] = truncateUtf8(utf8Decoder.decode(inflated), MAX_META_TEXT_BYTES)
          }
        }
      } else if (chunkType === 'iTXt') {
        const sep = findZero(data, start, end)
        if (sep > start && sep + 2 < end) {
          const compressionFlag = data[sep + 1]
          const compressionMethod = data[sep + 2]
          if ((compressionFlag === 0 || compressionFlag === 1) && compressionMethod === 0) {
            const langEnd = findZero(data, sep + 3, end)
            if (langEnd >= 0) {
              const transEnd = findZero(data, langEnd + 1, end)
              if (transEnd >= 0) {
                const key = latin1Decoder.decode(data.subarray(start, sep))
                const rawVal = data.subarray(transEnd + 1, end)
                if (compressionFlag === 0) {
                  texts[key] = truncateUtf8(utf8Decoder.decode(rawVal), MAX_META_TEXT_BYTES)
                } else {
                  const inflated = await decompressBounded(rawVal, 'deflate', MAX_META_TEXT_BYTES)
                  if (inflated) {
                    texts[key] = truncateUtf8(utf8Decoder.decode(inflated), MAX_META_TEXT_BYTES)
                  }
                }
              }
            }
          }
        }
      }
    }
    if (chunkType === 'IEND') break
    off = end + 4
  }
  return texts
}

export function pngHeaderSniff(data: Uint8Array): {
  complete: boolean
  hasCommentChunk: boolean
  hasIdat: boolean
  width: number
  height: number
  colorType: number
  bitDepth: number
} {
  if (!isPngBytes(data) || data.length < 33) {
    return { complete: false, hasCommentChunk: false, hasIdat: false, width: 0, height: 0, colorType: 0, bitDepth: 0 }
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let hasCommentChunk = false
  let hasIdat = false
  let off = 8
  while (off + 12 <= data.length) {
    const chunkLen = view.getUint32(off, false)
    const chunkType = readAscii(data, off + 4, 4)
    const start = off + 8
    const end = start + chunkLen
    if (chunkLen < 0 || end + 4 > data.length) {
      return { complete: false, hasCommentChunk, hasIdat, width, height, colorType, bitDepth }
    }
    if (chunkType === 'IHDR' && chunkLen >= 13) {
      width = view.getUint32(start, false)
      height = view.getUint32(start + 4, false)
      bitDepth = data[start + 8] ?? 0
      colorType = data[start + 9] ?? 0
    } else if (chunkType === 'tEXt' || chunkType === 'iTXt' || chunkType === 'zTXt') {
      const sep = findZero(data, start, end)
      if (sep > start) {
        const key = latin1Decoder.decode(data.subarray(start, sep))
        if (key === 'Comment' || key === 'Software' || key === 'Source') {
          hasCommentChunk = true
        }
      }
    } else if (chunkType === 'IDAT') {
      hasIdat = true
    } else if (chunkType === 'IEND') {
      return { complete: true, hasCommentChunk, hasIdat, width, height, colorType, bitDepth }
    }
    off = end + 4
  }
  return { complete: false, hasCommentChunk, hasIdat, width, height, colorType, bitDepth }
}

function readPngIhdr(data: Uint8Array): { width: number; height: number; bitDepth: number; colorType: number } | null {
  if (data.length < 33 || !isPngBytes(data)) return null
  if (readAscii(data, 12, 4) !== 'IHDR') return null
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  return {
    width: view.getUint32(16, false),
    height: view.getUint32(20, false),
    bitDepth: data[24] ?? 0,
    colorType: data[25] ?? 0,
  }
}

const STEALTH_HEADER_BYTES = STEALTH_MAGIC_LEN + 4
const STEALTH_HEADER_BITS = STEALTH_HEADER_BYTES * 8

export type StealthColumnReader = (startCol: number, colCount: number) => Uint8ClampedArray | Uint8Array

function readAlphaBitsFromColumns(
  readCols: StealthColumnReader,
  height: number,
  startBit: number,
  numBytes: number
): Uint8Array | null {
  const endBit = startBit + numBytes * 8
  const startCol = Math.floor(startBit / height)
  const endCol = Math.floor((endBit - 1) / height)
  const colCount = endCol - startCol + 1
  const pix = readCols(startCol, colCount)
  const out = new Uint8Array(numBytes)
  let col = 0
  let y = startBit - startCol * height
  for (let k = 0; k < numBytes * 8; k += 1) {
    const bit = (pix[(y * colCount + col) * 4 + 3] ?? 0) & 1
    const byteIdx = k >> 3
    out[byteIdx] = ((out[byteIdx] ?? 0) << 1) | bit
    y += 1
    if (y === height) {
      y = 0
      col += 1
    }
  }
  return out
}

function readRgbBitsFromColumns(
  readCols: StealthColumnReader,
  height: number,
  startBit: number,
  numBytes: number
): Uint8Array | null {
  const endBit = startBit + numBytes * 8
  const startPixel = Math.floor(startBit / 3)
  const endPixel = Math.floor((endBit - 1) / 3)
  const startCol = Math.floor(startPixel / height)
  const endCol = Math.floor(endPixel / height)
  const colCount = endCol - startCol + 1
  const pix = readCols(startCol, colCount)
  const out = new Uint8Array(numBytes)
  let col = 0
  let y = startPixel - startCol * height
  let ch = startBit % 3
  for (let k = 0; k < numBytes * 8; k += 1) {
    const bit = (pix[(y * colCount + col) * 4 + ch] ?? 0) & 1
    const byteIdx = k >> 3
    out[byteIdx] = ((out[byteIdx] ?? 0) << 1) | bit
    ch += 1
    if (ch === 3) {
      ch = 0
      y += 1
      if (y === height) {
        y = 0
        col += 1
      }
    }
  }
  return out
}

async function parseStealthWithColumnReader(
  readCols: StealthColumnReader,
  width: number,
  height: number,
  hasAlpha: boolean
): Promise<Record<string, string> | null> {
  let payload: Uint8Array | null = null
  const tryMagics = async (
    totalBits: number,
    readBits: (startBit: number, numBytes: number) => Uint8Array | null,
    magics: readonly string[]
  ): Promise<Uint8Array | null> => {
    if (STEALTH_HEADER_BITS > totalBits) return null
    const header = readBits(0, STEALTH_HEADER_BYTES)
    if (!header) return null
    const headerMagic = latin1Decoder.decode(header.subarray(0, STEALTH_MAGIC_LEN))
    if (!magics.includes(headerMagic)) return null
    const bitLen = new DataView(header.buffer, header.byteOffset, header.byteLength).getUint32(
      STEALTH_MAGIC_LEN,
      false
    )
    if (bitLen === 0 || bitLen % 8 !== 0) return null
    const byteLen = bitLen / 8
    if (byteLen > MAX_STEALTH_PAYLOAD_BYTES || STEALTH_HEADER_BITS + bitLen > totalBits) return null
    const raw = readBits(STEALTH_HEADER_BITS, byteLen)
    if (!raw) return null
    if (!headerMagic.endsWith('comp')) return raw
    return decompressBounded(raw, 'gzip', MAX_STEALTH_PAYLOAD_BYTES)
  }

  if (hasAlpha) {
    payload = await tryMagics(
      width * height,
      (startBit, numBytes) => readAlphaBitsFromColumns(readCols, height, startBit, numBytes),
      ['stealth_pngcomp', 'stealth_pnginfo']
    )
  }
  if (!payload) {
    payload = await tryMagics(
      width * height * 3,
      (startBit, numBytes) => readRgbBitsFromColumns(readCols, height, startBit, numBytes),
      ['stealth_rgbcomp', 'stealth_rgbinfo']
    )
  }
  if (!payload || payload.length === 0) return null
  try {
    const parsed = JSON.parse(utf8Decoder.decode(payload)) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const texts: Record<string, string> = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string') {
        texts[k] = truncateUtf8(v, MAX_META_TEXT_BYTES)
      }
    }
    return texts
  } catch {
    return null
  }
}

export async function parseStealthFromRGBA(
  pix: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  hasAlpha: boolean
): Promise<Record<string, string> | null> {
  const readCols: StealthColumnReader = (startCol, colCount) => {
    if (startCol === 0 && colCount === width) return pix
    const slice = new Uint8Array(colCount * height * 4)
    for (let y = 0; y < height; y += 1) {
      const srcOff = (y * width + startCol) * 4
      slice.set(pix.subarray(srcOff, srcOff + colCount * 4), y * colCount * 4)
    }
    return slice
  }
  return parseStealthWithColumnReader(readCols, width, height, hasAlpha)
}

export async function parsePngStealthMetadata(
  data: Uint8Array,
  maxPixels: number
): Promise<{ texts: Record<string, string> | null; noiseWarning: boolean }> {
  const ihdr = readPngIhdr(data)
  if (!ihdr || ihdr.bitDepth !== 8 || (ihdr.colorType !== 6 && ihdr.colorType !== 2)) {
    return { texts: null, noiseWarning: false }
  }
  if (ihdr.width <= 0 || ihdr.height <= 0 || ihdr.width * ihdr.height > maxPixels) {
    return { texts: null, noiseWarning: false }
  }
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas === 'undefined') {
    return { texts: null, noiseWarning: false }
  }
  try {
    const blob = new Blob([toExactArrayBuffer(data)], { type: 'image/png' })
    const bitmap = await createImageBitmap(blob, {
      premultiplyAlpha: 'none',
      colorSpaceConversion: 'none',
    })
    try {
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) return { texts: null, noiseWarning: false }
      ctx.drawImage(bitmap, 0, 0)
      const colCache = new Map<string, Uint8ClampedArray>()
      const readCols: StealthColumnReader = (startCol, colCount) => {
        const key = `${startCol}:${colCount}`
        const hit = colCache.get(key)
        if (hit) return hit
        const buf = ctx.getImageData(startCol, 0, colCount, bitmap.height).data
        if (colCache.size < 4) colCache.set(key, buf)
        return buf
      }
      const texts = await parseStealthWithColumnReader(
        readCols,
        bitmap.width,
        bitmap.height,
        ihdr.colorType === 6
      )
      return { texts, noiseWarning: false }
    } finally {
      bitmap.close()
    }
  } catch {
    return { texts: null, noiseWarning: true }
  }
}

function extractWebPExif(data: Uint8Array): Uint8Array | null {
  if (!isWebPBytes(data)) return null
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  let off = 12
  while (off + 8 <= data.length) {
    const id = readAscii(data, off, 4)
    const sz = view.getUint32(off + 4, true)
    const start = off + 8
    const end = start + sz
    if (sz < 0 || end > data.length) break
    if (id === 'EXIF' && sz <= MAX_CHUNK_DATA_BYTES) {
      return data.subarray(start, end)
    }
    off = end + (sz & 1)
  }
  return null
}

function decodeUtf16(raw: Uint8Array, littleEndian: boolean): string {
  const n = Math.floor(raw.length / 2)
  if (n === 0) return ''
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
  const units = new Uint16Array(n)
  for (let i = 0; i < n; i += 1) {
    units[i] = view.getUint16(i * 2, littleEndian)
  }
  let out = ''
  const chunkSize = 4096
  for (let i = 0; i < units.length; i += chunkSize) {
    out += String.fromCharCode(...units.subarray(i, i + chunkSize))
  }
  return out
}

function startsWithAscii(data: Uint8Array, prefix: string): boolean {
  if (data.length < prefix.length) return false
  for (let i = 0; i < prefix.length; i += 1) {
    if (data[i] !== prefix.charCodeAt(i)) return false
  }
  return true
}

function scanExifUserComment(
  exif: Uint8Array,
  littleEndian: boolean,
  ifdOff: number,
  depth: number,
  visited: Set<number>
): string {
  if (depth > 2 || ifdOff < 0 || ifdOff + 2 > exif.length || visited.has(ifdOff)) return ''
  visited.add(ifdOff)
  const view = new DataView(exif.buffer, exif.byteOffset, exif.byteLength)
  const entryCount = Math.min(view.getUint16(ifdOff, littleEndian), 512)
  for (let i = 0; i < entryCount; i += 1) {
    const eoff = ifdOff + 2 + i * 12
    if (eoff + 12 > exif.length) break
    const tag = view.getUint16(eoff, littleEndian)
    const typ = view.getUint16(eoff + 2, littleEndian)
    const count = view.getUint32(eoff + 4, littleEndian)
    const valOff = view.getUint32(eoff + 8, littleEndian)
    if (tag === 0x8769) {
      const sub = scanExifUserComment(exif, littleEndian, valOff, depth + 1, visited)
      if (sub) return sub
      continue
    }
    if (tag !== 0x9286 || (typ !== 1 && typ !== 2 && typ !== 7) || count <= 0 || count > MAX_CHUNK_DATA_BYTES) {
      continue
    }
    let raw: Uint8Array
    if (count <= 4) {
      raw = exif.subarray(eoff + 8, eoff + 8 + count)
    } else {
      if (valOff + count > exif.length) continue
      raw = exif.subarray(valOff, valOff + count)
    }
    let decoded: string
    if (startsWithAscii(raw, 'UNICODE\0')) {
      decoded = decodeUtf16(raw.subarray(8), littleEndian)
    } else if (startsWithAscii(raw, 'ASCII\0\0\0')) {
      decoded = utf8Decoder.decode(raw.subarray(8))
    } else {
      decoded = utf8Decoder.decode(raw)
    }
    decoded = decoded.replace(/\0+$/g, '').replace(/^\uFEFF/, '').trim()
    if (decoded) return truncateUtf8(decoded, MAX_META_TEXT_BYTES)
  }
  return ''
}

export function parseWebPExifMetadata(data: Uint8Array): Record<string, string> | null {
  let exif = extractWebPExif(data)
  if (!exif || exif.length < 8) return null
  if (startsWithAscii(exif, 'Exif\0\0')) {
    exif = exif.subarray(6)
  }
  if (exif.length < 8) return null
  const marker = readAscii(exif, 0, 2)
  let littleEndian: boolean
  if (marker === 'II') littleEndian = true
  else if (marker === 'MM') littleEndian = false
  else return null
  const view = new DataView(exif.buffer, exif.byteOffset, exif.byteLength)
  if (view.getUint16(2, littleEndian) !== 42) return null
  const ifdOff = view.getUint32(4, littleEndian)
  const uc = scanExifUserComment(exif, littleEndian, ifdOff, 0, new Set())
  if (!uc) return null
  if (uc.startsWith('{')) {
    try {
      const obj = JSON.parse(uc) as unknown
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        const unwrapped: Record<string, string> = {}
        let hasWrapperKey = false
        for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
          if (k === 'Comment' || k === 'Description' || k === 'parameters' || k === 'Source' || k === 'Software') {
            hasWrapperKey = true
          }
          if (typeof v === 'string') {
            unwrapped[k] = truncateUtf8(v, MAX_META_TEXT_BYTES)
          } else if (v && typeof v === 'object') {
            unwrapped[k] = truncateUtf8(JSON.stringify(v), MAX_META_TEXT_BYTES)
          }
        }
        if (hasWrapperKey && (unwrapped.Comment || unwrapped.Description || unwrapped.parameters)) {
          return unwrapped
        }
      }
    } catch {
      // Fall through.
    }
    return { Comment: uc }
  }
  return null
}

const NOVELAI_MODEL_BY_HASH: Record<string, string> = {
  '0ADF9AB7': 'nai-diffusion-5-full',
  DB276663: 'nai-diffusion-5-curated',
  '657484A5': 'nai-diffusion-5-full-inpainting',
  '4BDE2A90': 'nai-diffusion-4-5-full',
  C02D4F98: 'nai-diffusion-4-5-curated',
  '37442FCA': 'nai-diffusion-4-full',
}

function inferNovelAIModel(...sources: string[]): string {
  const nonHashParts: string[] = []
  for (const raw of sources) {
    if (!raw) continue
    for (const tok of raw.split(/[^0-9a-fA-F]+/)) {
      if (tok.length === 8) {
        const mapped = NOVELAI_MODEL_BY_HASH[tok.toUpperCase()]
        if (mapped) return mapped
      }
    }
    for (const part of raw.split(/\s+/)) {
      if (!part || /^[0-9a-fA-F]{8}$/.test(part)) continue
      nonHashParts.push(part)
    }
  }
  const lower = nonHashParts.join(' ').toLowerCase()
  const isCurated = lower.includes('curated')
  const isInpaint = lower.includes('inpaint') || lower.includes('infill')
  const isMedium = lower.includes('medium')
  if (lower.includes('4.5') || lower.includes('4-5')) {
    return isCurated ? 'nai-diffusion-4-5-curated' : 'nai-diffusion-4-5-full'
  }
  if (lower.includes('5')) {
    if (isCurated && isInpaint) return 'nai-diffusion-5-curated-inpainting'
    if (isCurated) return 'nai-diffusion-5-curated'
    if (isInpaint) return 'nai-diffusion-5-full-inpainting'
    if (isMedium) return 'nai-diffusion-5-full-medium'
    return 'nai-diffusion-5-full'
  }
  if (lower.includes('4')) {
    return isCurated ? 'nai-diffusion-4-curated-preview' : 'nai-diffusion-4-full'
  }
  if (lower.includes('3')) return 'nai-diffusion-3'
  return 'nai-diffusion-5-full'
}

function extractArtists(prompt: string): string[] {
  const out: string[] = []
  ARTIST_PATTERN.lastIndex = 0
  let match = ARTIST_PATTERN.exec(prompt)
  while (match !== null && out.length < 8) {
    const name = (match[1] ?? '').trim()
    if (name && !out.includes(name)) {
      out.push(truncateUtf8(name, 80))
    }
    match = ARTIST_PATTERN.exec(prompt)
  }
  return out
}

function detectR18Hint(prompt: string, filename: string): boolean {
  return R18_HINT_REGEX.test(`${prompt} ${filename}`)
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

function hasV4CaptionObject(v: unknown): boolean {
  return isRecord(v) && isRecord(v.caption)
}

function parseStrictComment(
  texts: Record<string, string>,
  filename: string,
  sourceFormat: ParsedNovelAIMeta['sourceFormat']
): ParsedNovelAIMeta | null {
  const rawComment = (texts.Comment ?? '').replace(/^\uFEFF/, '').trim()
  if (!rawComment.startsWith('{')) return null
  let obj: unknown
  try {
    obj = JSON.parse(rawComment)
  } catch {
    return null
  }
  if (!isRecord(obj)) return null
  if ('req_type' in obj) return null

  const v4Prompt = isRecord(obj.v4_prompt) && isRecord(obj.v4_prompt.caption) ? obj.v4_prompt.caption : null
  const v4Neg =
    isRecord(obj.v4_negative_prompt) && isRecord(obj.v4_negative_prompt.caption)
      ? obj.v4_negative_prompt.caption
      : null

  let prompt = typeof obj.prompt === 'string' ? obj.prompt : ''
  if (!prompt && texts.Description) prompt = texts.Description
  if (!prompt && v4Prompt && typeof v4Prompt.base_caption === 'string') prompt = v4Prompt.base_caption

  let undesired = typeof obj.uc === 'string' ? obj.uc : ''
  if (!undesired && v4Neg && typeof v4Neg.base_caption === 'string') undesired = v4Neg.base_caption

  const steps = typeof obj.steps === 'number' && Number.isFinite(obj.steps) ? Math.trunc(obj.steps) : null
  const scale = typeof obj.scale === 'number' && Number.isFinite(obj.scale) ? obj.scale : null
  const cfgRescale =
    typeof obj.cfg_rescale === 'number' && Number.isFinite(obj.cfg_rescale) ? obj.cfg_rescale : null
  const sampler = typeof obj.sampler === 'string' ? truncateUtf8(obj.sampler, 64) : ''
  const noiseSchedule = typeof obj.noise_schedule === 'string' ? truncateUtf8(obj.noise_schedule, 64) : ''
  let seed = ''
  if (typeof obj.seed === 'string') seed = truncateUtf8(obj.seed, 64)
  else if (typeof obj.seed === 'number' && Number.isFinite(obj.seed)) seed = String(Math.trunc(obj.seed))

  const characters: NovelAICharacter[] = []
  if (v4Prompt && Array.isArray(v4Prompt.char_captions)) {
    for (let i = 0; i < Math.min(12, v4Prompt.char_captions.length); i += 1) {
      const ch = v4Prompt.char_captions[i]
      if (!isRecord(ch) || typeof ch.char_caption !== 'string') continue
      const caption = ch.char_caption.trim()
      if (!caption) continue
      let pos: string | undefined
      if (Array.isArray(ch.centers) && ch.centers.length > 0 && isRecord(ch.centers[0])) {
        const x = ch.centers[0].x
        const y = ch.centers[0].y
        if (typeof x === 'number' && typeof y === 'number') {
          pos = `${x.toFixed(2)}, ${y.toFixed(2)}`
        }
      }
      characters.push({
        name: `Character ${i + 1}`,
        pos,
        prompt: truncateUtf8(caption, 2048),
      })
    }
  }

  const hasFields =
    Boolean(prompt.trim()) ||
    Boolean(undesired.trim()) ||
    steps !== null ||
    scale !== null ||
    Boolean(sampler) ||
    Boolean(seed) ||
    characters.length > 0
  if (!hasFields) return null

  const software = (texts.Software ?? '').toLowerCase()
  const sourceText = (texts.Source ?? '').toLowerCase()
  const commentSource = typeof obj.source === 'string' ? obj.source.toLowerCase() : ''
  const hasNovelAISig =
    software.includes('novelai') || sourceText.includes('novelai') || commentSource.includes('novelai')
  const hasV4Sig = hasV4CaptionObject(obj.v4_prompt) || hasV4CaptionObject(obj.v4_negative_prompt)
  if (!hasNovelAISig && !hasV4Sig) return null

  const finalPrompt = truncateUtf8(prompt, MAX_META_TEXT_BYTES)
  return {
    sourceFormat,
    model: inferNovelAIModel(
      texts.Source ?? '',
      typeof obj.source === 'string' ? obj.source : '',
      typeof obj.model === 'string' ? obj.model : '',
      typeof obj.model_name === 'string' ? obj.model_name : '',
      typeof obj.model_hash === 'string' ? obj.model_hash : ''
    ),
    steps,
    scale,
    cfgRescale,
    sampler,
    noiseSchedule,
    seed,
    prompt: finalPrompt,
    undesired: truncateUtf8(undesired, MAX_META_TEXT_BYTES),
    artists: extractArtists(finalPrompt),
    characters,
    autoR18Hint: detectR18Hint(finalPrompt, filename),
  }
}

export async function parseStrictNovelAIMetadata(
  data: Uint8Array,
  filename: string,
  options?: { parseStealth?: boolean; maxPixels?: number }
): Promise<{ meta: ParsedNovelAIMeta | null; stealthNoiseWarning: boolean }> {
  if (isPngBytes(data)) {
    const texts = await parsePngTextChunks(data)
    const fromText = parseStrictComment(texts, filename, 'png_text')
    if (fromText) return { meta: fromText, stealthNoiseWarning: false }

    if (options?.parseStealth !== false) {
      const stealth = await parsePngStealthMetadata(data, options?.maxPixels ?? 40_000_000)
      if (stealth.texts) {
        const fromStealth = parseStrictComment(stealth.texts, filename, 'png_stealth')
        if (fromStealth) return { meta: fromStealth, stealthNoiseWarning: false }
      }
      return { meta: null, stealthNoiseWarning: stealth.noiseWarning }
    }
    return { meta: null, stealthNoiseWarning: false }
  }
  if (isWebPBytes(data)) {
    const exif = parseWebPExifMetadata(data)
    if (exif) {
      const fromExif = parseStrictComment(exif, filename, 'webp_exif')
      return { meta: fromExif, stealthNoiseWarning: false }
    }
  }
  return { meta: null, stealthNoiseWarning: false }
}

export { parseStealthWithColumnReader }

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', toExactArrayBuffer(data))
  const bytes = new Uint8Array(digest)
  let out = ''
  for (let i = 0; i < bytes.length; i += 1) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, '0')
  }
  return out
}

export function toExactBytesBuffer(data: Uint8Array): ArrayBuffer {
  return toExactArrayBuffer(data)
}
