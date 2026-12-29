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

export interface ExtractedZipFile {
  file: File
  sourcePath: string
  suggestedGallery: string
}

const IMAGE_EXT_REGEX = /\.(png|jpe?g|webp|gif)$/i
const MAX_ZIP_ENTRIES = 2000
const MAX_EXTRACTED_BYTES = 500 * 1024 * 1024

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

function extToMime(filename: string): string {
  const lower = filename.toLowerCase()
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.gif')) return 'image/gif'
  return 'image/png'
}

export async function extractZipImagesClient(
  zipFile: File
): Promise<{ files: ExtractedZipFile[]; skipped: number }> {
  const buffer = await zipFile.arrayBuffer()
  const view = new DataView(buffer)
  const bytes = new Uint8Array(buffer)

  let eocd = -1
  const minOffset = Math.max(0, bytes.length - 65558)
  for (let i = bytes.length - 22; i >= minOffset; i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd === -1) {
    throw new Error('Invalid ZIP archive')
  }

  const totalEntries = view.getUint16(eocd + 10, true)
  let ptr = view.getUint32(eocd + 16, true)
  const baseName = zipFile.name.replace(/\.zip$/i, '')

  const tasks: Array<{
    name: string
    method: number
    compSize: number
    localOffset: number
  }> = []

  let skipped = 0
  for (let i = 0; i < totalEntries; i += 1) {
    if (ptr + 46 > bytes.length || view.getUint32(ptr, true) !== 0x02014b50) {
      break
    }
    const flags = view.getUint16(ptr + 8, true)
    const method = view.getUint16(ptr + 10, true)
    const compSize = view.getUint32(ptr + 20, true)
    const nameLen = view.getUint16(ptr + 28, true)
    const extraLen = view.getUint16(ptr + 30, true)
    const commentLen = view.getUint16(ptr + 32, true)
    const localOffset = view.getUint32(ptr + 42, true)
    const rawName = bytes.subarray(ptr + 46, ptr + 46 + nameLen)
    const name = flags & 0x800 ? decodeUtf8(rawName) : decodeLatin1(rawName)
    ptr += 46 + nameLen + extraLen + commentLen

    if (
      name.endsWith('/') ||
      name.startsWith('__MACOSX/') ||
      name.includes('..') ||
      name.startsWith('/') ||
      !IMAGE_EXT_REGEX.test(name)
    ) {
      continue
    }
    if (tasks.length < MAX_ZIP_ENTRIES) {
      tasks.push({ name, method, compSize, localOffset })
    } else {
      skipped += 1
    }
  }

  const files: ExtractedZipFile[] = []
  let extractedTotal = 0

  for (const task of tasks) {
    if (
      task.localOffset + 30 > bytes.length ||
      view.getUint32(task.localOffset, true) !== 0x04034b50
    ) {
      skipped += 1
      continue
    }
    const localNameLen = view.getUint16(task.localOffset + 26, true)
    const localExtraLen = view.getUint16(task.localOffset + 28, true)
    const dataStart = task.localOffset + 30 + localNameLen + localExtraLen
    const compSlice = bytes.subarray(dataStart, dataStart + task.compSize)

    let outBuffer: ArrayBuffer | null = null
    if (task.method === 0) {
      outBuffer = new Uint8Array(compSlice).buffer
    } else if (
      task.method === 8 &&
      typeof DecompressionStream !== 'undefined'
    ) {
      try {
        const stream = new DecompressionStream('deflate-raw')
        const writer = stream.writable.getWriter()
        await writer.write(compSlice)
        await writer.close()
        outBuffer = await new Response(stream.readable).arrayBuffer()
      } catch {
        outBuffer = null
      }
    }

    if (!outBuffer || extractedTotal + outBuffer.byteLength > MAX_EXTRACTED_BYTES) {
      skipped += 1
      continue
    }
    extractedTotal += outBuffer.byteLength
    const leaf = task.name.split('/').pop() || 'image.png'
    const firstDir = task.name.includes('/') ? task.name.split('/')[0] : ''
    const file = new File([outBuffer], leaf, { type: extToMime(leaf) })
    files.push({
      file,
      sourcePath: `${baseName} / ${task.name}`,
      suggestedGallery: firstDir || baseName,
    })
  }

  return { files, skipped }
}

interface DropEntryLike {
  isFile: boolean
  isDirectory: boolean
  name: string
  file?: (cb: (f: File) => void, err?: () => void) => void
  createReader?: () => {
    readEntries: (cb: (entries: DropEntryLike[]) => void, err?: () => void) => void
  }
}

async function walkEntry(
  entry: DropEntryLike,
  prefix: string,
  out: Array<{ file: File; relPath: string }>
): Promise<void> {
  if (entry.isFile && entry.file) {
    await new Promise<void>((resolve) => {
      entry.file?.(
        (file) => {
          out.push({ file, relPath: prefix ? `${prefix}/${file.name}` : file.name })
          resolve()
        },
        () => resolve()
      )
    })
    return
  }
  if (entry.isDirectory && entry.createReader) {
    const reader = entry.createReader()
    const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name
    const allEntries: DropEntryLike[] = []
    await new Promise<void>((resolve) => {
      const readBatch = () => {
        reader.readEntries(
          (batch) => {
            if (batch.length === 0) {
              resolve()
              return
            }
            allEntries.push(...batch)
            readBatch()
          },
          () => resolve()
        )
      }
      readBatch()
    })
    for (const child of allEntries) {
      await walkEntry(child, nextPrefix, out)
    }
  }
}

export async function gatherDroppedFiles(
  dataTransfer: DataTransfer
): Promise<Array<{ file: File; relPath: string }>> {
  const items = dataTransfer.items
  if (items && items.length > 0) {
    const entries: DropEntryLike[] = []
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i]
      if (!item || typeof item.webkitGetAsEntry !== 'function') continue
      const entry = item.webkitGetAsEntry() as DropEntryLike | null
      if (entry) entries.push(entry)
    }
    if (entries.length > 0) {
      const out: Array<{ file: File; relPath: string }> = []
      for (const entry of entries) {
        await walkEntry(entry, '', out)
      }
      return out
    }
  }
  return [...dataTransfer.files].map((file) => ({
    file,
    relPath: file.webkitRelativePath || file.name,
  }))
}
