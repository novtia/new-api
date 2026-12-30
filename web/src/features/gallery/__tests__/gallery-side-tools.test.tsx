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

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRef } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { GallerySideTools } from '../components/gallery-side-tools'
import {
  GALLERY_MAX_BLOCKED_TAG_LENGTH,
  GALLERY_MAX_BLOCKED_TAGS,
} from '../constants'
import {
  loadGalleryBlockedTags,
  mergeBlockedTags,
  parseBlockedTagInput,
  saveGalleryBlockedTags,
} from '../lib/blocked-tags'
import { isDragUrlExpiringSoon } from '../lib/drag-data'
import {
  buildGalleryProgressKey,
  loadGalleryReadingProgress,
  saveGalleryReadingProgress,
} from '../lib/reading-progress'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en', resolvedLanguage: 'en' },
  }),
}))

describe('GallerySideTools and reading progress', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('persists per-user reading progress and ignores random sort keys', () => {
    const k1 = buildGalleryProgressKey({
      scope: 'all',
      q: ' moon ',
      models: ['b', 'a'],
      ratios: [],
      meta: [],
      artists: [],
      sort: 'custom',
    })
    const k2 = buildGalleryProgressKey({
      scope: 'all',
      q: 'moon',
      models: ['a', 'b'],
      ratios: [],
      meta: [],
      artists: [],
      sort: 'custom',
    })
    expect(k1).toBe(k2)
    expect(
      buildGalleryProgressKey({
        scope: 'all',
        q: '',
        models: [],
        ratios: [],
        meta: [],
        artists: [],
        sort: 'random',
      })
    ).toBeNull()

    saveGalleryReadingProgress(7, k1, {
      page: 5,
      artworkId: 222,
      scrollY: 1280.4,
      updatedAt: 100,
    })
    expect(loadGalleryReadingProgress(7, k2)).toEqual({
      page: 5,
      artworkId: 222,
      scrollY: 1280,
      updatedAt: 100,
    })
    expect(loadGalleryReadingProgress(8, k2)).toBeNull()

    // Prunes entries beyond 40 keeping the newest ones.
    for (let i = 1; i <= 45; i += 1) {
      saveGalleryReadingProgress(9, `scope:${i}`, {
        page: i,
        updatedAt: i * 10,
      })
    }
    expect(loadGalleryReadingProgress(9, 'scope:1')).toBeNull()
    expect(loadGalleryReadingProgress(9, 'scope:45')?.page).toBe(45)
  })

  it('renders pagination tool card, supports clamped input jump, prev/next, and back-to-top', async () => {
    const onJumpToPage = vi.fn()
    const onBackToTop = vi.fn()
    const noop = vi.fn()
    const user = userEvent.setup()

    render(
      <GallerySideTools
        visible
        scrollbarVisible
        thumbHeight={48}
        thumbTop={12}
        canScrollTop
        currentPage={3}
        totalPages={12}
        trackRef={createRef<HTMLDivElement>()}
        thumbRef={createRef<HTMLDivElement>()}
        onTrackPointerDown={noop}
        onThumbPointerDown={noop}
        onThumbPointerMove={noop}
        onThumbPointerUp={noop}
        onThumbPointerCancel={noop}
        onBackToTop={onBackToTop}
        onJumpToPage={onJumpToPage}
      />
    )

    expect(screen.getByText('/ 12')).toBeInTheDocument()
    const input = screen.getByRole('textbox', { name: 'Page number' })
    expect(input).toHaveValue('3')

    await user.click(input)
    await user.clear(input)
    await user.type(input, '99{Enter}')
    expect(onJumpToPage).toHaveBeenCalledWith(12)

    await user.click(screen.getByRole('button', { name: 'Previous page' }))
    expect(onJumpToPage).toHaveBeenCalledWith(2)

    await user.click(screen.getByRole('button', { name: 'Next page' }))
    expect(onJumpToPage).toHaveBeenCalledWith(4)

    await user.click(screen.getByRole('button', { name: 'Back to top' }))
    expect(onBackToTop).toHaveBeenCalledTimes(1)
  })

  it('normalizes, validates, and persists per-user blocked tags and isolates progress keys', () => {
    const baseKey = buildGalleryProgressKey({
      scope: 'all',
      q: '',
      models: [],
      ratios: [],
      meta: [],
      artists: [],
      sort: 'custom',
    })
    expect(
      buildGalleryProgressKey({
        scope: 'all',
        q: '',
        models: [],
        ratios: [],
        meta: [],
        artists: [],
        blockedTags: [],
        sort: 'custom',
      })
    ).toBe(baseKey)

    const kA = buildGalleryProgressKey({
      scope: 'all',
      q: '',
      models: [],
      ratios: [],
      meta: [],
      artists: [],
      blockedTags: ['Furry', 'nsfw'],
      sort: 'custom',
    })
    const kB = buildGalleryProgressKey({
      scope: 'all',
      q: '',
      models: [],
      ratios: [],
      meta: [],
      artists: [],
      blockedTags: ['NSFW', 'furry'],
      sort: 'custom',
    })
    expect(kA).toBe(kB)
    expect(kA).not.toBe(baseKey)

    expect(parseBlockedTagInput(' nsfw, gore，furry\nblood\r\n ')).toEqual([
      'nsfw',
      'gore',
      'furry',
      'blood',
    ])

    const tooLong = 'a'.repeat(GALLERY_MAX_BLOCKED_TAG_LENGTH + 1)
    const merged = mergeBlockedTags(
      ['NSFW'],
      ['nsfw', 'gore', tooLong, 'furry']
    )
    expect(merged).toEqual({
      tags: ['NSFW', 'gore', 'furry'],
      added: 2,
      duplicates: 1,
      tooLong: 1,
      overflow: 0,
    })

    const fullList = Array.from(
      { length: GALLERY_MAX_BLOCKED_TAGS },
      (_, i) => `t${i}`
    )
    const overflowed = mergeBlockedTags(fullList, ['extra'])
    expect(overflowed.tags).toHaveLength(GALLERY_MAX_BLOCKED_TAGS)
    expect(overflowed.overflow).toBe(1)

    saveGalleryBlockedTags(7, ['NSFW', 'nsfw', 'gore'])
    expect(loadGalleryBlockedTags(7)).toEqual(['NSFW', 'gore'])
    expect(loadGalleryBlockedTags(8)).toEqual([])

    window.localStorage.setItem('moyan_gallery_blocked_tags_v1:9', '{bad-json')
    expect(loadGalleryBlockedTags(9)).toEqual([])

    saveGalleryBlockedTags(7, [])
    expect(
      window.localStorage.getItem('moyan_gallery_blocked_tags_v1:7')
    ).toBeNull()
  })

  it('detects missing, invalid, and soon-to-expire signed drag URLs', () => {
    const nowSec = Math.floor(Date.now() / 1000)
    expect(isDragUrlExpiringSoon(undefined)).toBe(true)
    expect(isDragUrlExpiringSoon('/api/gallery-media/1/file')).toBe(true)
    expect(
      isDragUrlExpiringSoon(
        `/api/gallery-media/1/file?exp=${nowSec + 20}&sig=abc&mode=drag`,
        60
      )
    ).toBe(true)
    expect(
      isDragUrlExpiringSoon(
        `/api/gallery-media/1/file?exp=${nowSec + 240}&sig=abc&mode=drag`,
        60
      )
    ).toBe(false)
  })
})
