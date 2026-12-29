/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/

import { describe, expect, it } from 'vitest'

import { parsePngPreviewBuffer } from '../lib/png-meta'

function buildPngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length, false)
  for (let i = 0; i < 4; i += 1) {
    out[4 + i] = type.charCodeAt(i)
  }
  out.set(data, 8)
  return out
}

function buildMinimalPng(width: number, height: number, commentJson: string): ArrayBuffer {
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdr = new Uint8Array(13)
  const ihdrView = new DataView(ihdr.buffer)
  ihdrView.setUint32(0, width, false)
  ihdrView.setUint32(4, height, false)

  const key = new TextEncoder().encode('Comment\0')
  const val = new TextEncoder().encode(commentJson)
  const textPayload = new Uint8Array(key.length + val.length)
  textPayload.set(key, 0)
  textPayload.set(val, key.length)

  const chunks = [
    sig,
    buildPngChunk('IHDR', ihdr),
    buildPngChunk('tEXt', textPayload),
    buildPngChunk('IEND', new Uint8Array(0)),
  ]
  const total = chunks.reduce((sum, c) => sum + c.length, 0)
  const combined = new Uint8Array(total)
  let off = 0
  for (const c of chunks) {
    combined.set(c, off)
    off += c.length
  }
  return combined.buffer
}

describe('png-meta', () => {
  it('reads dimensions, prompt metadata, and detects R18 hint from NovelAI PNG tEXt chunk', () => {
    const buf = buildMinimalPng(
      832,
      1216,
      JSON.stringify({ prompt: 'artist:wlop, nsfw, moonlight' })
    )
    const meta = parsePngPreviewBuffer(buf, 'sample.png')
    expect(meta.width).toBe(832)
    expect(meta.height).toBe(1216)
    expect(meta.hasMetadata).toBe(true)
    expect(meta.autoR18Hint).toBe(true)
  })
})
