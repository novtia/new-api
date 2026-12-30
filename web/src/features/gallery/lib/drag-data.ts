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

import type { GalleryArtwork } from '../types'

function escapeHtmlAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

export function isDragUrlExpiringSoon(
  url: string | undefined,
  bufferSec = 60
): boolean {
  if (!url) return true
  try {
    const parsed = new URL(url, window.location.origin)
    const exp = Number(parsed.searchParams.get('exp'))
    if (!Number.isFinite(exp) || exp <= 0) return true
    return exp - Math.floor(Date.now() / 1000) < bufferSec
  } catch {
    return true
  }
}

export function applyArtworkDragData(
  dataTransfer: DataTransfer,
  artwork: GalleryArtwork,
  dragUrl: string | undefined,
  effectAllowed: DataTransfer['effectAllowed']
): void {
  const targetUrl = dragUrl || artwork.drag_url || artwork.file_url
  const absoluteDragUrl = new URL(targetUrl, window.location.origin).toString()
  const safeName =
    (artwork.original_filename || artwork.title || 'artwork.png')
      .replaceAll(/[\r\n:\\/]/g, '_')
      .trim() || 'artwork.png'
  const html = `<img src="${escapeHtmlAttr(absoluteDragUrl)}" alt="${escapeHtmlAttr(artwork.title || safeName)}">`
  dataTransfer.effectAllowed = effectAllowed
  dataTransfer.setData('text/uri-list', absoluteDragUrl)
  dataTransfer.setData('text/plain', absoluteDragUrl)
  dataTransfer.setData('text/html', html)
  // Intentionally omit non-standard `DownloadURL`: on Windows, Chromium maps
  // `DownloadURL` to a delay-rendered `CF_HDROP` that returns `DV_E_FORMATETC`
  // during `IDropTarget::DragEnter` (`in_drag_loop_`), which aborts native OLE
  // drop targets such as `super_drag_and_drop` (Aaalice_NAI_Launcher). Native
  // `<img>` drag already supplies `CFSTR_FILEDESCRIPTORW` + `dataTransfer.files`.
}
