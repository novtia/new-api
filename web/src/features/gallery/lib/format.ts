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

import { formatNumber } from '@/lib/format'

import type { GalleryArtwork } from '../types'

export function formatStorageBytes(bytes: number, locale?: string): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${formatNumber(bytes, locale)} B`
  if (bytes < 1024 * 1024) {
    return `${formatNumber(bytes / 1024, locale)} KB`
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${formatNumber(bytes / (1024 * 1024), locale)} MB`
  }
  return `${formatNumber(bytes / (1024 * 1024 * 1024), locale)} GB`
}

export function formatMegapixels(
  width: number,
  height: number,
  locale?: string
): string {
  return `${formatNumber((width * height) / 1_000_000, locale)} MP`
}

const KNOWN_RATIOS: ReadonlyArray<[number, string]> = [
  [2 / 3, '2:3'],
  [3 / 2, '3:2'],
  [1, '1:1'],
  [16 / 9, '16:9'],
  [9 / 16, '9:16'],
  [4 / 3, '4:3'],
  [3 / 4, '3:4'],
  [7 / 9, '7:9'],
  [9 / 7, '9:7'],
  [2, '2:1'],
  [4 / 7, '4:7'],
  [7 / 4, '7:4'],
  [22 / 15, '22:15'],
]

export function formatAspectRatio(width: number, height: number): string {
  const ratio = width / Math.max(1, height)
  for (const [target, label] of KNOWN_RATIOS) {
    if (Math.abs(ratio - target) < 0.045) return label
  }
  return `${ratio.toFixed(2)}:1`
}

export function buildArtworkMetaJson(artwork: GalleryArtwork): string {
  return JSON.stringify(
    {
      title: artwork.title,
      file: artwork.original_filename,
      author: artwork.author_name,
      visibility: artwork.effective_visibility,
      model: artwork.model,
      width: artwork.width,
      height: artwork.height,
      steps: artwork.steps,
      scale: artwork.scale,
      cfg_rescale: artwork.cfg_rescale,
      sampler: artwork.sampler,
      noise_schedule: artwork.noise_schedule,
      seed: artwork.seed,
      r18: artwork.is_r18,
      artists: artwork.artists,
      prompt: artwork.prompt,
      undesired: artwork.undesired,
      characters: artwork.characters,
      source: artwork.source_path,
      sha256: artwork.sha256,
    },
    null,
    2
  )
}

export interface PromptSegment {
  offset: number
  text: string
  weighted: boolean
}

const WEIGHT_SEGMENT_PATTERN = /(-?\d+(?:\.\d+)?::[^:]+::|\{[^}]+\})/g

export function splitWeightedPrompt(prompt: string): PromptSegment[] {
  if (!prompt) return []
  const segments: PromptSegment[] = []
  let lastIndex = 0
  WEIGHT_SEGMENT_PATTERN.lastIndex = 0
  let match = WEIGHT_SEGMENT_PATTERN.exec(prompt)
  while (match !== null) {
    if (match.index > lastIndex) {
      segments.push({
        offset: lastIndex,
        text: prompt.slice(lastIndex, match.index),
        weighted: false,
      })
    }
    segments.push({
      offset: match.index,
      text: match[0],
      weighted: true,
    })
    lastIndex = match.index + match[0].length
    match = WEIGHT_SEGMENT_PATTERN.exec(prompt)
  }
  if (lastIndex < prompt.length) {
    segments.push({
      offset: lastIndex,
      text: prompt.slice(lastIndex),
      weighted: false,
    })
  }
  return segments
}
