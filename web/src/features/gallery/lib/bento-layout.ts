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

import type { GalleryLayoutMode } from '../types'

export interface LayoutInputItem {
  id: number
  width: number
  height: number
}

export interface PlacedLayoutItem<T extends LayoutInputItem> {
  item: T
  left: number
  top: number
  width: number
  height: number
  span: 1 | 2
}

export interface JustifiedLayoutRow<T extends LayoutInputItem> {
  items: Array<{ item: T; width: number; height: number }>
}

export interface ComputedMasonryLayout<T extends LayoutInputItem> {
  placed: Array<PlacedLayoutItem<T>>
  containerHeight: number
  cols: number
  gap: number
}

export function resolveColumnCount(
  containerWidth: number,
  density: number
): number {
  const capped = Math.max(2, Math.min(6, density))
  if (containerWidth < 520) return 2
  if (containerWidth < 780) return Math.min(capped, 3)
  if (containerWidth < 1040) return Math.min(capped, 4)
  if (containerWidth < 1260) return Math.min(capped, 5)
  return capped
}

function spanForItem(
  layout: GalleryLayoutMode,
  cols: number,
  width: number,
  height: number
): 1 | 2 {
  if (layout === 'masonry') return 1
  const ratio = width / Math.max(1, height)
  if (cols >= 3 && ratio >= 1.2) return 2
  if (cols === 2 && ratio >= 1.45) return 2
  return 1
}

export function computeBentoMasonryLayout<T extends LayoutInputItem>(
  items: T[],
  containerWidth: number,
  density: number,
  layout: GalleryLayoutMode
): ComputedMasonryLayout<T> {
  const safeWidth = Math.max(260, containerWidth)
  const gap = safeWidth < 640 ? 10 : 12
  const cols = resolveColumnCount(safeWidth, density)
  if (items.length === 0) {
    return { placed: [], containerHeight: 0, cols, gap }
  }

  const colW = (safeWidth - gap * (cols - 1)) / cols
  const colY = Array.from({ length: cols }, () => 0)
  const placed: Array<PlacedLayoutItem<T>> = []
  let lastSpan2Col = -1

  for (const item of items) {
    const span = spanForItem(layout, cols, item.width, item.height)
    let bestCol = 0
    let bestY = Number.POSITIVE_INFINITY
    let bestScore = Number.POSITIVE_INFINITY

    for (let c = 0; c <= cols - span; c += 1) {
      let maxHeight = 0
      let minHeight = Number.POSITIVE_INFINITY
      for (let k = 0; k < span; k += 1) {
        const y = colY[c + k] ?? 0
        if (y > maxHeight) maxHeight = y
        if (y < minHeight) minHeight = y
      }
      const gapDiff = maxHeight - minHeight
      const staggerPenalty =
        span === 2 && cols >= 4 && c === lastSpan2Col ? colW * 0.45 : 0
      const score = maxHeight + gapDiff * 0.45 + staggerPenalty
      if (score < bestScore) {
        bestScore = score
        bestY = maxHeight
        bestCol = c
      }
    }

    if (span === 2) lastSpan2Col = bestCol

    const ratio = Math.max(0.48, Math.min(2.3, item.width / Math.max(1, item.height)))
    const cardW = span === 1 ? colW : colW * span + gap * (span - 1)
    const cardH = Math.max(120, Math.round(cardW / ratio))

    placed.push({
      item,
      left: Math.round(bestCol * (colW + gap)),
      top: Math.round(bestY),
      width: Math.round(cardW),
      height: cardH,
      span,
    })

    for (let k = 0; k < span; k += 1) {
      colY[bestCol + k] = bestY + cardH + gap
    }
  }

  return {
    placed,
    containerHeight: Math.max(0, Math.max(...colY) - gap),
    cols,
    gap,
  }
}

export function computeJustifiedRows<T extends LayoutInputItem>(
  items: T[],
  containerWidth: number,
  density: number
): { rows: Array<JustifiedLayoutRow<T>>; gap: number } {
  const safeWidth = Math.max(260, containerWidth)
  const gap = safeWidth < 640 ? 10 : 12
  const baseHeights: Record<number, number> = { 3: 320, 4: 270, 5: 230, 6: 195 }
  let targetH = baseHeights[density] ?? 220
  if (safeWidth < 640) targetH = Math.min(targetH, 165)

  const rows: Array<JustifiedLayoutRow<T>> = []
  let current: Array<{ item: T; ratio: number }> = []
  let ratioSum = 0

  const flush = (full: boolean) => {
    if (current.length === 0) return
    const avail = safeWidth - gap * (current.length - 1)
    const rowH = Math.max(
      120,
      Math.min(
        420,
        full ? avail / ratioSum : Math.min(targetH * 1.08, avail / ratioSum)
      )
    )
    rows.push({
      items: current.map((entry) => ({
        item: entry.item,
        width: Math.round(entry.ratio * rowH),
        height: Math.round(rowH),
      })),
    })
    current = []
    ratioSum = 0
  }

  for (const item of items) {
    const ratio = Math.max(0.5, Math.min(2.4, item.width / Math.max(1, item.height)))
    current.push({ item, ratio })
    ratioSum += ratio
    if (ratioSum * targetH + gap * (current.length - 1) >= safeWidth) {
      flush(true)
    }
  }
  flush(false)

  return { rows, gap }
}
