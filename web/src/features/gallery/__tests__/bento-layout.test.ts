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

import {
  computeBentoMasonryLayout,
  computeJustifiedRows,
} from '../lib/bento-layout'

const SAMPLE_ITEMS = [
  { id: 1, width: 832, height: 1216 },
  { id: 2, width: 832, height: 1216 },
  { id: 3, width: 1216, height: 832 },
  { id: 4, width: 896, height: 1152 },
  { id: 5, width: 768, height: 1344 },
  { id: 6, width: 1408, height: 960 },
  { id: 7, width: 832, height: 1216 },
  { id: 8, width: 1344, height: 768 },
]

describe('bento-layout', () => {
  it('spans landscape images across 2 columns and avoids overlaps across viewports', () => {
    for (const width of [1400, 1168, 900, 640, 400]) {
      const result = computeBentoMasonryLayout(SAMPLE_ITEMS, width, 6, 'smart')
      expect(result.placed).toHaveLength(SAMPLE_ITEMS.length)
      if (width >= 640) {
        const landscapes = result.placed.filter(
          (p) => p.item.width / p.item.height >= 1.2
        )
        expect(landscapes.every((p) => p.span === 2)).toBe(true)
      }
      for (let i = 0; i < result.placed.length; i += 1) {
        for (let j = i + 1; j < result.placed.length; j += 1) {
          const a = result.placed[i]
          const b = result.placed[j]
          if (!a || !b) continue
          const overlaps =
            a.left < b.left + b.width - 1 &&
            a.left + a.width > b.left + 1 &&
            a.top < b.top + b.height - 1 &&
            a.top + a.height > b.top + 1
          expect(overlaps).toBe(false)
        }
      }
    }
  })

  it('staggers consecutive 2-column landscapes horizontally on 6-col desktop', () => {
    const result = computeBentoMasonryLayout(SAMPLE_ITEMS, 1400, 6, 'smart')
    const l1 = result.placed.find((p) => p.item.id === 3)
    const l2 = result.placed.find((p) => p.item.id === 6)
    expect(l1).toBeDefined()
    expect(l2).toBeDefined()
    expect(l1?.left).not.toBe(l2?.left)
  })

  it('keeps single-column span in masonry mode and builds justified rows', () => {
    const masonry = computeBentoMasonryLayout(SAMPLE_ITEMS, 1400, 6, 'masonry')
    expect(masonry.placed.every((p) => p.span === 1)).toBe(true)

    const justified = computeJustifiedRows(SAMPLE_ITEMS, 1200, 5)
    expect(justified.rows.length).toBeGreaterThan(0)
    expect(
      justified.rows.reduce((sum, row) => sum + row.items.length, 0)
    ).toBe(SAMPLE_ITEMS.length)
  })
})
