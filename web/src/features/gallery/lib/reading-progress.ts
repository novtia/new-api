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

import type { GallerySortMode } from '../types'

const GALLERY_PROGRESS_STORAGE_PREFIX = 'moyan_gallery_reading_progress_v1:'
const MAX_PROGRESS_ENTRIES = 40

export interface GalleryReadingProgress {
  page: number
  artworkId?: number
  scrollY?: number
  updatedAt: number
}

function progressStorageKey(userId: number): string {
  return `${GALLERY_PROGRESS_STORAGE_PREFIX}${userId}`
}

export function buildGalleryProgressKey(params: {
  scope: string
  q: string
  models: string[]
  ratios: string[]
  meta: string[]
  artists: string[]
  blockedTags?: string[]
  sort: GallerySortMode
}): string | null {
  if (params.sort === 'random') return null
  const parts = [
    params.scope,
    params.sort,
    params.q.trim(),
    [...params.models].sort().join(','),
    [...params.ratios].sort().join(','),
    [...params.meta].sort().join(','),
    [...params.artists].sort().join(','),
  ]
  const excluded = [...(params.blockedTags ?? [])]
    .map((tag) => tag.trim().toLowerCase())
    .filter(Boolean)
    .sort()
    .join(',')
  if (excluded) {
    parts.push(`ex:${excluded}`)
  }
  return parts.join('|')
}

function readProgressMap(
  userId: number
): Record<string, GalleryReadingProgress> {
  if (typeof window === 'undefined') return {}
  try {
    const raw = window.localStorage.getItem(progressStorageKey(userId))
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {}
    }
    return parsed as Record<string, GalleryReadingProgress>
  } catch {
    return {}
  }
}

export function loadGalleryReadingProgress(
  userId: number,
  key: string | null
): GalleryReadingProgress | null {
  if (!key) return null
  const entry = readProgressMap(userId)[key]
  if (!entry || typeof entry.page !== 'number' || !Number.isFinite(entry.page)) {
    return null
  }
  const page = Math.max(1, Math.floor(entry.page))
  return {
    page,
    artworkId:
      typeof entry.artworkId === 'number' && entry.artworkId > 0
        ? entry.artworkId
        : undefined,
    scrollY:
      typeof entry.scrollY === 'number' && entry.scrollY >= 0
        ? entry.scrollY
        : undefined,
    updatedAt:
      typeof entry.updatedAt === 'number' && entry.updatedAt > 0
        ? entry.updatedAt
        : 0,
  }
}

export function saveGalleryReadingProgress(
  userId: number,
  key: string | null,
  entry: GalleryReadingProgress
): void {
  if (!key || typeof window === 'undefined') return
  try {
    const map = readProgressMap(userId)
    map[key] = {
      page: Math.max(1, Math.floor(entry.page)),
      artworkId:
        typeof entry.artworkId === 'number' && entry.artworkId > 0
          ? entry.artworkId
          : undefined,
      scrollY:
        typeof entry.scrollY === 'number' && entry.scrollY >= 0
          ? Math.round(entry.scrollY)
          : undefined,
      updatedAt: entry.updatedAt || Date.now(),
    }
    const entries = Object.entries(map)
    if (entries.length > MAX_PROGRESS_ENTRIES) {
      entries.sort((a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0))
      const trimmed = Object.fromEntries(entries.slice(0, MAX_PROGRESS_ENTRIES))
      window.localStorage.setItem(
        progressStorageKey(userId),
        JSON.stringify(trimmed)
      )
      return
    }
    window.localStorage.setItem(
      progressStorageKey(userId),
      JSON.stringify(map)
    )
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}
