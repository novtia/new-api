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

export type GalleryVisibility = 'public' | 'private'
export type GalleryLayoutMode = 'smart' | 'justified' | 'masonry'
export type GallerySortMode =
  | 'custom'
  | 'newest'
  | 'likes'
  | 'resolution'
  | 'random'

export interface GalleryCharacter {
  name: string
  pos?: string
  prompt: string
}

export interface GalleryCollection {
  id: number
  owner_id: number
  name: string
  description: string
  visibility: GalleryVisibility
  sort_order: number
  created_at: number
  updated_at: number
  count: number
  cover_url: string
  cover_is_r18: boolean
  author_name: string
  editable: boolean
}

export interface GalleryCollectionsResponse {
  items: GalleryCollection[]
  counts: {
    all: number
    fav: number
    recent: number
  }
}

export interface GalleryArtwork {
  id: number
  owner_id: number
  gallery_id: number | null
  title: string
  original_filename: string
  source_path: string
  visibility: GalleryVisibility
  effective_visibility: GalleryVisibility
  is_r18: boolean
  width: number
  height: number
  mime_type: string
  size_bytes: number
  thumb_bytes: number
  sha256: string
  model: string
  steps: number | null
  scale: number | null
  cfg_rescale: number | null
  sampler: string
  noise_schedule: string
  seed: string
  artists: string[]
  prompt: string
  undesired: string
  characters: GalleryCharacter[]
  has_metadata: boolean
  likes_count: number
  liked: boolean
  sort_order: number
  created_at: number
  updated_at: number
  author_name: string
  author_avatar_url: string
  thumb_url: string
  file_url: string
  download_url: string
  drag_url?: string
  can_edit: boolean
}

export interface GalleryArtworksResponse {
  items: GalleryArtwork[]
  total: number
  page: number
  page_size: number
}

export interface GalleryArtistItem {
  name: string
  count: number
}

export interface GalleryQuota {
  private_limit_bytes: number
  private_used_bytes: number
  private_remaining_bytes: number
  total_private_used_bytes: number
  public_used_bytes: number
  public_remaining_bytes: number
  reserve_bytes: number
  disk_total_bytes: number
  disk_free_bytes: number
}

export interface GalleryUploadResultItem {
  filename: string
  status: 'created' | 'dup' | 'skipped' | 'quota_exceeded' | 'invalid_file' | 'error'
  message?: string
  artwork?: GalleryArtwork
  gallery_id?: number
}

export interface PendingUploadItem {
  id: string
  kind: 'image' | 'archive'
  file: File
  name: string
  previewUrl: string
  width: number
  height: number
  bytes: number
  sourcePath: string
  suggestedGallery: string
  isR18: boolean
  hasMetadata: boolean
  autoR18Hint: boolean
  skippedReason?: string
  uploadStatus?: 'pending' | 'uploading' | 'created' | 'dup' | 'error'
  uploadMessage?: string
}

export interface GalleryQueryParams {
  scope: string
  q: string
  models: string[]
  ratios: string[]
  meta: string[]
  artists: string[]
  exclude?: string[]
  sort: GallerySortMode
  salt: string
  page: number
  pageSize: number
}

export interface GalleryAuthUser {
  id: number
  discord_id: string
  username: string
  display_name: string
  avatar_url: string
  is_admin: boolean
}

export interface GalleryAuthMeResponse {
  user: GalleryAuthUser | null
  discord_available: boolean
  turnstile_enabled: boolean
  turnstile_site_key: string
}

export interface GalleryExtensionTarget {
  available: boolean
  filename?: string
  size_bytes?: number
  sha256?: string
  signed?: boolean
  download_url?: string
}

export interface GalleryExtensionMeta {
  available: boolean
  version?: string
  built_at?: string
  targets: {
    chromium?: GalleryExtensionTarget
    firefox?: GalleryExtensionTarget
  }
  limits?: {
    max_file_bytes: number
    max_image_pixels: number
    max_image_edge: number
  }
}

export interface GalleryExtensionToken {
  id: number
  gallery_user_id: number
  name: string
  token_prefix: string
  created_at: number
  last_used_at: number
  expires_at: number
  revoked_at: number
}

export interface GalleryExtensionTokensResponse {
  items: GalleryExtensionToken[]
  max_active: number
}

export interface GalleryExtensionCreateTokenResponse {
  token: string
  item: GalleryExtensionToken
}
