import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { crc32, deflateSync, gzipSync } from 'node:zlib'

import {
  parsePngTextChunks,
  parseStealthFromRGBA,
  parseStealthWithColumnReader,
  parseStrictNovelAIMetadata,
} from '../src/novelai-meta'

interface ChunkSpec {
  type: 'tEXt' | 'iTXt' | 'zTXt'
  key: string
  value: string
  compressed?: boolean
}

interface FixtureCase {
  name: string
  kind: 'png_text' | 'png_stealth' | 'webp_exif' | 'jpeg_exif'
  filename: string
  chunks?: ChunkSpec[]
  extraChunks?: ChunkSpec[]
  magic?: string
  width?: number
  height?: number
  payload?: string
  endian?: 'big' | 'little'
  encoding?: 'utf16' | 'ascii'
  tagType?: number
  userComment?: string
  expectMatch: boolean
  expectModel?: string
  expectPrompt?: string
  expectSeed?: string
  expectR18?: boolean
}

const fixtures = JSON.parse(
  readFileSync(path.join(import.meta.dir, 'fixtures', 'novelai-meta-cases.json'), 'utf8')
) as FixtureCase[]

const enc = new TextEncoder()

function makeChunk(type: string, payload: Uint8Array): Uint8Array {
  const typeBytes = enc.encode(type)
  const out = new Uint8Array(12 + payload.byteLength)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, payload.byteLength, false)
  out.set(typeBytes, 4)
  out.set(payload, 8)
  const crcInput = new Uint8Array(4 + payload.byteLength)
  crcInput.set(typeBytes, 0)
  crcInput.set(payload, 4)
  dv.setUint32(8 + payload.byteLength, crc32(crcInput) >>> 0, false)
  return out
}

function encodeSpecChunk(spec: ChunkSpec): Uint8Array {
  const key = enc.encode(spec.key)
  const val = enc.encode(spec.value)
  if (spec.type === 'tEXt') {
    const p = new Uint8Array(key.length + 1 + val.length)
    p.set(key, 0)
    p.set(val, key.length + 1)
    return makeChunk('tEXt', p)
  }
  if (spec.type === 'zTXt') {
    const comp = new Uint8Array(deflateSync(val))
    const p = new Uint8Array(key.length + 2 + comp.length)
    p.set(key, 0)
    p.set(comp, key.length + 2)
    return makeChunk('zTXt', p)
  }
  const flag = spec.compressed ? 1 : 0
  const data = spec.compressed ? new Uint8Array(deflateSync(val)) : val
  const p = new Uint8Array(key.length + 5 + data.length)
  p.set(key, 0)
  p[key.length + 1] = flag
  p.set(data, key.length + 5)
  return makeChunk('iTXt', p)
}

function buildPng(w: number, h: number, chunks: ChunkSpec[]): Uint8Array {
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdr = new Uint8Array(13)
  const iv = new DataView(ihdr.buffer)
  iv.setUint32(0, w, false)
  iv.setUint32(4, h, false)
  ihdr[8] = 8
  ihdr[9] = 6
  const raw = new Uint8Array((w * 4 + 1) * h)
  const parts = [sig, makeChunk('IHDR', ihdr), ...chunks.map(encodeSpecChunk), makeChunk('IDAT', new Uint8Array(deflateSync(raw))), makeChunk('IEND', new Uint8Array(0))]
  const total = parts.reduce((acc, p) => acc + p.byteLength, 0)
  const out = new Uint8Array(total)
  let pos = 0
  for (const p of parts) {
    out.set(p, pos)
    pos += p.byteLength
  }
  return out
}

function buildStealthRgba(w: number, h: number, magic: string, payload: string): Uint8Array {
  const rawPayload = enc.encode(payload)
  const body = magic.endsWith('comp') ? new Uint8Array(gzipSync(rawPayload)) : rawPayload
  const magicBytes = enc.encode(magic)
  const packet = new Uint8Array(magicBytes.length + 4 + body.length)
  packet.set(magicBytes, 0)
  new DataView(packet.buffer).setUint32(magicBytes.length, body.length * 8, false)
  packet.set(body, magicBytes.length + 4)

  const rgba = new Uint8Array(w * h * 4)
  for (let i = 0; i < w * h; i += 1) {
    rgba[i * 4 + 3] = 255
  }
  const isRgb = magic.startsWith('stealth_rgb')
  for (let byteIdx = 0; byteIdx < packet.length; byteIdx += 1) {
    const b = packet[byteIdx] ?? 0
    for (let bitIdx = 0; bitIdx < 8; bitIdx += 1) {
      const bit = (b >> (7 - bitIdx)) & 1
      const pos = byteIdx * 8 + bitIdx
      if (isRgb) {
        const pixelIdx = Math.floor(pos / 3)
        const ch = pos % 3
        const x = Math.floor(pixelIdx / h)
        const y = pixelIdx % h
        const off = (y * w + x) * 4 + ch
        rgba[off] = ((rgba[off] ?? 0) & 0xfe) | bit
      } else {
        const x = Math.floor(pos / h)
        const y = pos % h
        const off = (y * w + x) * 4 + 3
        rgba[off] = ((rgba[off] ?? 0) & 0xfe) | bit
      }
    }
  }
  return rgba
}

function buildWebpExif(tc: FixtureCase): Uint8Array {
  const le = tc.endian === 'little'
  let uc: Uint8Array
  if (tc.encoding === 'utf16') {
    const str = tc.userComment ?? ''
    uc = new Uint8Array(8 + str.length * 2)
    uc.set(enc.encode('UNICODE\0'), 0)
    const dv = new DataView(uc.buffer)
    for (let i = 0; i < str.length; i += 1) {
      dv.setUint16(8 + i * 2, str.charCodeAt(i), le)
    }
  } else {
    const body = enc.encode(tc.userComment ?? '')
    uc = new Uint8Array(8 + body.length)
    uc.set(enc.encode('ASCII\0\0\0'), 0)
    uc.set(body, 8)
  }

  const tiff = new Uint8Array(26 + uc.length)
  const tv = new DataView(tiff.buffer)
  tiff.set(enc.encode(le ? 'II' : 'MM'), 0)
  tv.setUint16(2, 42, le)
  tv.setUint32(4, 8, le)
  tv.setUint16(8, 1, le)
  tv.setUint16(10, 0x9286, le)
  tv.setUint16(12, tc.tagType ?? 7, le)
  tv.setUint32(14, uc.length, le)
  tv.setUint32(18, 26, le)
  tv.setUint32(22, 0, le)
  tiff.set(uc, 26)

  const pad = tiff.length & 1
  const out = new Uint8Array(12 + 8 + tiff.length + pad)
  const ov = new DataView(out.buffer)
  out.set(enc.encode('RIFF'), 0)
  ov.setUint32(4, out.length - 8, true)
  out.set(enc.encode('WEBPEXIF'), 8)
  ov.setUint32(16, tiff.length, true)
  out.set(tiff, 20)
  return out
}

function buildJpegExif(userComment: string): Uint8Array {
  const body = enc.encode(userComment)
  const uc = new Uint8Array(8 + body.length)
  uc.set(enc.encode('ASCII\0\0\0'), 0)
  uc.set(body, 8)
  const tiff = new Uint8Array(26 + uc.length)
  const tv = new DataView(tiff.buffer)
  tiff.set(enc.encode('II'), 0)
  tv.setUint16(2, 42, true)
  tv.setUint32(4, 8, true)
  tv.setUint16(8, 1, true)
  tv.setUint16(10, 0x9286, true)
  tv.setUint16(12, 7, true)
  tv.setUint32(14, uc.length, true)
  tv.setUint32(18, 26, true)
  tiff.set(uc, 26)

  const payloadLen = 6 + tiff.length + 2
  const out = new Uint8Array(2 + 2 + payloadLen + 2)
  out[0] = 0xff
  out[1] = 0xd8
  out[2] = 0xff
  out[3] = 0xe1
  new DataView(out.buffer).setUint16(4, payloadLen, false)
  out.set(enc.encode('Exif\0\0'), 6)
  out.set(tiff, 12)
  out[out.length - 2] = 0xff
  out[out.length - 1] = 0xd9
  return out
}

describe('shared NovelAI metadata golden fixtures', () => {
  for (const tc of fixtures) {
    it(tc.name, async () => {
      if (tc.kind === 'png_stealth') {
        // Test text chunk independence + direct RGBA stealth decoding (headless Bun lacks createImageBitmap).
        const extraPng = buildPng(tc.width ?? 64, tc.height ?? 64, tc.extraChunks ?? [])
        const textChunks = await parsePngTextChunks(extraPng)
        expect(textChunks.Comment).toBeUndefined()

        const rgba = buildStealthRgba(tc.width ?? 64, tc.height ?? 64, tc.magic ?? 'stealth_pngcomp', tc.payload ?? '')
        const stealth = await parseStealthFromRGBA(
          rgba,
          tc.width ?? 64,
          tc.height ?? 64,
          !(tc.magic ?? '').startsWith('stealth_rgb')
        )
        expect(stealth).not.toBeNull()
        const combined = buildPng(64, 64, [
          ...(tc.extraChunks ?? []),
          ...Object.entries(stealth ?? {}).map(([key, value]) => ({ type: 'tEXt' as const, key, value })),
        ])
        const res = await parseStrictNovelAIMetadata(combined, tc.filename, { parseStealth: false })
        expect(Boolean(res.meta)).toBe(tc.expectMatch)
        if (tc.expectMatch && res.meta) {
          expect(res.meta.model).toBe(tc.expectModel ?? '')
          expect(res.meta.prompt).toBe(tc.expectPrompt ?? '')
          expect(res.meta.seed).toBe(tc.expectSeed ?? '')
          expect(res.meta.autoR18Hint).toBe(Boolean(tc.expectR18))
        }
        return
      }

      let bytes: Uint8Array
      if (tc.kind === 'png_text') {
        bytes = buildPng(16, 16, tc.chunks ?? [])
      } else if (tc.kind === 'webp_exif') {
        bytes = buildWebpExif(tc)
      } else {
        bytes = buildJpegExif(tc.userComment ?? '')
      }
      const res = await parseStrictNovelAIMetadata(bytes, tc.filename)
      expect(Boolean(res.meta)).toBe(tc.expectMatch)
      if (tc.expectMatch && res.meta) {
        expect(res.meta.model).toBe(tc.expectModel ?? '')
        expect(res.meta.prompt).toBe(tc.expectPrompt ?? '')
        expect(res.meta.seed).toBe(tc.expectSeed ?? '')
        expect(res.meta.autoR18Hint).toBe(Boolean(tc.expectR18))
      }
    })
  }

  it('reads only the header column when checking a non-stealth PNG', async () => {
    const requested: Array<[number, number]> = []
    const res = await parseStealthWithColumnReader(
      (startCol, colCount) => {
        requested.push([startCol, colCount])
        return new Uint8ClampedArray(colCount * 1024 * 4)
      },
      1024,
      1024,
      true
    )
    expect(res).toBeNull()
    expect(requested.length).toBeGreaterThan(0)
    for (const [startCol, colCount] of requested) {
      expect(startCol).toBe(0)
      expect(colCount).toBe(1)
    }
  })

  it('rejects oversized gzip stealth payloads without crashing', async () => {
    const big = 'A'.repeat(2 * 1024 * 1024 + 64)
    const comp = new Uint8Array(gzipSync(enc.encode(big)))
    // Build a header claiming comp.length * 8 bytes (> 2 MiB decompressed).
    const magic = enc.encode('stealth_pngcomp')
    const packet = new Uint8Array(magic.length + 4 + comp.length)
    packet.set(magic, 0)
    new DataView(packet.buffer).setUint32(magic.length, comp.length * 8, false)
    packet.set(comp, magic.length + 4)
    const w = 1024
    const h = 1024
    const rgba = new Uint8Array(w * h * 4)
    for (let i = 0; i < packet.length; i += 1) {
      const b = packet[i] ?? 0
      for (let bitIdx = 0; bitIdx < 8; bitIdx += 1) {
        const pos = i * 8 + bitIdx
        const x = Math.floor(pos / h)
        const y = pos % h
        rgba[(y * w + x) * 4 + 3] = ((b >> (7 - bitIdx)) & 1) | 0xfe
      }
    }
    const res = await parseStealthFromRGBA(rgba, w, h, true)
    expect(res).toBeNull()
  })
})
