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

export interface PngPreviewMeta {
  width: number
  height: number
  hasMetadata: boolean
  prompt: string
  autoR18Hint: boolean
}

const R18_HINT_REGEX = /\b(nsfw|rating:explicit|explicit|r18|r-18)\b/i

function decodeLatin1(bytes: Uint8Array): string {
  let out = ''
  for (const b of bytes) {
    out += String.fromCharCode(b)
  }
  return out
}

function decodeUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8').decode(bytes)
  } catch {
    return decodeLatin1(bytes)
  }
}

export function detectR18Hint(prompt: string, filename: string): boolean {
  return R18_HINT_REGEX.test(`${prompt} ${filename}`)
}

export function parsePngPreviewBuffer(
  buffer: ArrayBuffer,
  filename: string
): PngPreviewMeta {
  const bytes = new Uint8Array(buffer)
  const result: PngPreviewMeta = {
    width: 0,
    height: 0,
    hasMetadata: false,
    prompt: '',
    autoR18Hint: false,
  }
  if (
    bytes.length < 24 ||
    bytes[0] !== 137 ||
    bytes[1] !== 80 ||
    bytes[2] !== 78 ||
    bytes[3] !== 71
  ) {
    result.autoR18Hint = detectR18Hint('', filename)
    return result
  }

  const view = new DataView(buffer)
  const texts: Record<string, string> = {}
  let offset = 8
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset, false)
    const type = String.fromCharCode(
      bytes[offset + 4] ?? 0,
      bytes[offset + 5] ?? 0,
      bytes[offset + 6] ?? 0,
      bytes[offset + 7] ?? 0
    )
    const start = offset + 8
    const end = start + length
    if (end + 4 > bytes.length) break

    if (type === 'IHDR' && length >= 8) {
      result.width = view.getUint32(start, false)
      result.height = view.getUint32(start + 4, false)
    } else if (type === 'tEXt' && length <= 1024 * 1024) {
      const slice = bytes.subarray(start, end)
      const zeroIdx = slice.indexOf(0)
      if (zeroIdx > 0) {
        texts[decodeLatin1(slice.subarray(0, zeroIdx))] = decodeUtf8(
          slice.subarray(zeroIdx + 1)
        )
      }
    } else if (type === 'iTXt' && length <= 1024 * 1024) {
      const slice = bytes.subarray(start, end)
      const keyEnd = slice.indexOf(0)
      if (keyEnd > 0 && keyEnd + 2 < slice.length && slice[keyEnd + 1] === 0) {
        const langEnd = slice.indexOf(0, keyEnd + 3)
        if (langEnd >= 0) {
          const textEnd = slice.indexOf(0, langEnd + 1)
          if (textEnd >= 0) {
            texts[decodeLatin1(slice.subarray(0, keyEnd))] = decodeUtf8(
              slice.subarray(textEnd + 1)
            )
          }
        }
      }
    } else if (type === 'IEND') {
      break
    }
    offset = end + 4
  }

  if (texts.Comment) {
    try {
      const parsed = JSON.parse(texts.Comment) as { prompt?: string }
      result.hasMetadata = true
      result.prompt = parsed.prompt || texts.Description || ''
    } catch {
      result.prompt = texts.Description || ''
    }
  } else if (texts.parameters) {
    result.hasMetadata = true
    result.prompt = texts.parameters
  } else if (texts.Description) {
    result.hasMetadata = true
    result.prompt = texts.Description
  }
  result.autoR18Hint = detectR18Hint(result.prompt, filename)
  return result
}
