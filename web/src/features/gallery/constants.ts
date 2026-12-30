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

export const GALLERY_BLUR_R18_KEY = 'moyan_gallery_blur_r18'
export const GALLERY_BLOCKED_TAGS_KEY_PREFIX = 'moyan_gallery_blocked_tags_v1:'
export const GALLERY_MAX_BLOCKED_TAGS = 100
export const GALLERY_MAX_BLOCKED_TAG_LENGTH = 64
export const GALLERY_MAX_FILE_BYTES = 20 * 1024 * 1024
export const GALLERY_MAX_ARCHIVE_BYTES = 100 * 1024 * 1024
export const GALLERY_PAGE_SIZE = 60

export const GALLERY_MODELS = [
  'nai-diffusion-5-full',
  'nai-diffusion-5-curated',
  'nai-diffusion-5-full-medium',
  'nai-diffusion-5-full-inpainting',
  'nai-diffusion-5-curated-inpainting',
  'nai-diffusion-4-5-full',
  'nai-diffusion-4-5-curated',
  'nai-diffusion-4-full',
  'nai-diffusion-4-curated-preview',
  'nai-diffusion-3',
] as const

export const GALLERY_RATIO_FILTERS = [
  { key: 'portrait', labelKey: 'Portrait' },
  { key: 'landscape', labelKey: 'Landscape' },
  { key: 'square', labelKey: 'Square' },
  { key: 'ultrawide', labelKey: 'Ultrawide' },
] as const

export const GALLERY_META_FILTERS = [
  { key: 'has_artist', labelKey: 'Has artist tags' },
  { key: 'has_char', labelKey: 'Has characters' },
  { key: 'sfw_only', labelKey: 'Safe only' },
  { key: 'r18_only', labelKey: 'R18 only' },
] as const

export const GALLERY_SORT_OPTIONS = [
  { value: 'custom', labelKey: 'Custom order' },
  { value: 'newest', labelKey: 'Newest uploads' },
  { value: 'likes', labelKey: 'Most favorited' },
  { value: 'resolution', labelKey: 'Highest resolution' },
  { value: 'random', labelKey: 'Random shuffle' },
] as const
