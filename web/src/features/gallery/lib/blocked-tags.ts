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

import {
  GALLERY_BLOCKED_TAGS_KEY_PREFIX,
  GALLERY_MAX_BLOCKED_TAG_LENGTH,
  GALLERY_MAX_BLOCKED_TAGS,
} from '../constants'

export interface MergeBlockedTagsResult {
  tags: string[]
  added: number
  duplicates: number
  tooLong: number
  overflow: number
}

function blockedTagsStorageKey(userId: number): string {
  return `${GALLERY_BLOCKED_TAGS_KEY_PREFIX}${userId}`
}

export function parseBlockedTagInput(raw: string): string[] {
  return raw
    .split(/[,，\r\n]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
}

export function mergeBlockedTags(
  current: string[],
  incoming: string[]
): MergeBlockedTagsResult {
  const tags: string[] = []
  const seen = new Set<string>()
  for (const raw of current) {
    const trimmed = raw.trim()
    const key = trimmed.toLowerCase()
    if (
      !trimmed ||
      seen.has(key) ||
      [...trimmed].length > GALLERY_MAX_BLOCKED_TAG_LENGTH ||
      tags.length >= GALLERY_MAX_BLOCKED_TAGS
    ) {
      continue
    }
    seen.add(key)
    tags.push(trimmed)
  }

  let added = 0
  let duplicates = 0
  let tooLong = 0
  let overflow = 0

  for (const raw of incoming) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    if ([...trimmed].length > GALLERY_MAX_BLOCKED_TAG_LENGTH) {
      tooLong += 1
      continue
    }
    const key = trimmed.toLowerCase()
    if (seen.has(key)) {
      duplicates += 1
      continue
    }
    if (tags.length >= GALLERY_MAX_BLOCKED_TAGS) {
      overflow += 1
      continue
    }
    seen.add(key)
    tags.push(trimmed)
    added += 1
  }

  return { tags, added, duplicates, tooLong, overflow }
}

export function loadGalleryBlockedTags(userId: number): string[] {
  if (typeof window === 'undefined' || userId <= 0) return []
  try {
    const raw = window.localStorage.getItem(blockedTagsStorageKey(userId))
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const strings = parsed.filter(
      (item): item is string => typeof item === 'string'
    )
    return mergeBlockedTags([], strings).tags
  } catch {
    return []
  }
}

export function saveGalleryBlockedTags(userId: number, tags: string[]): void {
  if (typeof window === 'undefined' || userId <= 0) return
  try {
    const normalized = mergeBlockedTags([], tags).tags
    const key = blockedTagsStorageKey(userId)
    if (normalized.length === 0) {
      window.localStorage.removeItem(key)
      return
    }
    window.localStorage.setItem(key, JSON.stringify(normalized))
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}
