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

import axios from 'axios'

import { api } from '@/lib/api'
import { requireServerSuccess } from '@/lib/server-error-message'

import type {
  GalleryArtistItem,
  GalleryArtwork,
  GalleryArtworksResponse,
  GalleryAuthMeResponse,
  GalleryCollection,
  GalleryCollectionsResponse,
  GalleryExtensionCreateTokenResponse,
  GalleryExtensionMeta,
  GalleryExtensionTokensResponse,
  GalleryQueryParams,
  GalleryQuota,
  GalleryUploadResultItem,
  GalleryVisibility,
} from './types'

// Gallery uses its own Discord community cookie session; never let a 401
// trigger New API dashboard token refresh or redirect to /sign-in.
const galleryReqConfig = {
  skipAuthRefresh: true,
  skipErrorHandler: true,
} as const

export function isGalleryUnauthorizedError(error: unknown): boolean {
  return axios.isAxiosError(error) && error.response?.status === 401
}

export const galleryQueryKeys = {
  all: ['gallery'] as const,
  auth: () => [...galleryQueryKeys.all, 'auth'] as const,
  quota: () => [...galleryQueryKeys.all, 'quota'] as const,
  collections: () => [...galleryQueryKeys.all, 'collections'] as const,
  artists: () => [...galleryQueryKeys.all, 'artists'] as const,
  artworks: (params: GalleryQueryParams) =>
    [...galleryQueryKeys.all, 'artworks', params] as const,
  extensionMeta: () => [...galleryQueryKeys.all, 'extension-meta'] as const,
  extensionTokens: () => [...galleryQueryKeys.all, 'extension-tokens'] as const,
}

export async function fetchGalleryAuthMe(): Promise<GalleryAuthMeResponse> {
  const res = await api.get('/api/gallery/auth/me', galleryReqConfig)
  const payload = requireServerSuccess(res.data)
  return payload.data as GalleryAuthMeResponse
}

export interface GalleryShowcaseItem {
  id: number
  thumb_url: string
  width: number
  height: number
}

export async function fetchGalleryShowcase(
  limit = 60
): Promise<GalleryShowcaseItem[]> {
  const res = await api.get('/api/gallery/showcase', {
    ...galleryReqConfig,
    params: { limit },
  })
  const payload = requireServerSuccess(res.data)
  return (payload.data?.items as GalleryShowcaseItem[]) ?? []
}

export async function startGalleryDiscordLogin(
  turnstileToken?: string,
  returnTo?: string
): Promise<string> {
  const params: Record<string, string> = {}
  if (turnstileToken) params.turnstile = turnstileToken
  if (returnTo) params.return_to = returnTo
  const res = await api.get('/api/gallery/auth/discord/start', {
    ...galleryReqConfig,
    params: Object.keys(params).length > 0 ? params : undefined,
  })
  const payload = requireServerSuccess(res.data)
  const url = String(payload.data?.url ?? '')
  if (!url) throw new Error('discord_error')
  return url
}

export async function logoutGallery(): Promise<void> {
  const res = await api.post('/api/gallery/auth/logout', {}, galleryReqConfig)
  requireServerSuccess(res.data)
}

export async function fetchGalleryQuota(): Promise<GalleryQuota> {
  const res = await api.get('/api/gallery/quota', galleryReqConfig)
  const payload = requireServerSuccess(res.data)
  return payload.data as GalleryQuota
}

export async function fetchGalleryCollections(): Promise<GalleryCollectionsResponse> {
  const res = await api.get('/api/gallery/collections', galleryReqConfig)
  const payload = requireServerSuccess(res.data)
  return payload.data as GalleryCollectionsResponse
}

export async function fetchGalleryArtists(): Promise<GalleryArtistItem[]> {
  const res = await api.get('/api/gallery/artists', galleryReqConfig)
  const payload = requireServerSuccess(res.data)
  return (payload.data as GalleryArtistItem[]) ?? []
}

export async function fetchGalleryArtworks(
  params: GalleryQueryParams
): Promise<GalleryArtworksResponse> {
  const query = new URLSearchParams()
  query.set('scope', params.scope)
  if (params.q.trim()) query.set('q', params.q.trim())
  if (params.models.length > 0) query.set('model', params.models.join(','))
  if (params.ratios.length > 0) query.set('ratio', params.ratios.join(','))
  if (params.meta.length > 0) query.set('meta', params.meta.join(','))
  if (params.artists.length > 0) query.set('artist', params.artists.join(','))
  for (const tag of params.exclude ?? []) {
    const trimmed = tag.trim()
    if (trimmed) query.append('exclude', trimmed)
  }
  query.set('sort', params.sort)
  if (params.sort === 'random') query.set('salt', params.salt)
  query.set('page', String(params.page))
  query.set('page_size', String(params.pageSize))

  const res = await api.get(
    `/api/gallery/artworks?${query.toString()}`,
    galleryReqConfig
  )
  const payload = requireServerSuccess(res.data)
  return payload.data as GalleryArtworksResponse
}

export async function fetchGalleryArtwork(id: number): Promise<GalleryArtwork> {
  const res = await api.get(`/api/gallery/artworks/${id}`, galleryReqConfig)
  const payload = requireServerSuccess(res.data)
  return payload.data as GalleryArtwork
}

export async function createGalleryCollection(input: {
  name: string
  description: string
  visibility: GalleryVisibility
}): Promise<GalleryCollection> {
  const res = await api.post('/api/gallery/collections', input, galleryReqConfig)
  const payload = requireServerSuccess(res.data)
  return payload.data as GalleryCollection
}

export async function updateGalleryCollection(
  id: number,
  input: {
    name: string
    description: string
    visibility: GalleryVisibility
  }
): Promise<GalleryCollection> {
  const res = await api.put(
    `/api/gallery/collections/${id}`,
    input,
    galleryReqConfig
  )
  const payload = requireServerSuccess(res.data)
  return payload.data as GalleryCollection
}

export async function deleteGalleryCollection(id: number): Promise<void> {
  const res = await api.delete(`/api/gallery/collections/${id}`, galleryReqConfig)
  requireServerSuccess(res.data)
}

export async function uploadGalleryImageBatch(input: {
  items: Array<{
    file: File
    autoGalleryName?: string
    sourcePath?: string
    isR18: boolean
  }>
  galleryId?: number | null
  visibility: GalleryVisibility
  stripMetadata: boolean
  dedup: boolean
  onProgress?: (loadedBytes: number, totalBytes: number) => void
}): Promise<GalleryUploadResultItem[]> {
  const form = new FormData()
  if (input.galleryId) form.append('gallery_id', String(input.galleryId))
  form.append('visibility', input.visibility)
  form.append('strip_metadata', String(input.stripMetadata))
  form.append('dedup', String(input.dedup))
  for (const item of input.items) {
    form.append('files', item.file, item.file.name)
    form.append('auto_gallery_names', item.autoGalleryName ?? '')
    form.append('source_paths', item.sourcePath ?? '')
    form.append('is_r18_list', String(item.isR18))
  }

  const res = await api.post('/api/gallery/artworks/upload', form, {
    ...galleryReqConfig,
    headers: { 'Content-Type': 'multipart/form-data' },
    onUploadProgress: input.onProgress
      ? (event) => {
          input.onProgress?.(event.loaded, event.total ?? 0)
        }
      : undefined,
  })
  const payload = requireServerSuccess(res.data)
  return (payload.data?.results as GalleryUploadResultItem[]) ?? []
}

export async function uploadGalleryArchive(input: {
  file: File
  galleryId?: number | null
  autoGallery: boolean
  visibility: GalleryVisibility
  isR18: boolean
  stripMetadata: boolean
  dedup: boolean
  onProgress?: (loadedBytes: number, totalBytes: number) => void
}): Promise<GalleryUploadResultItem[]> {
  const form = new FormData()
  form.append('archive', input.file, input.file.name)
  if (input.galleryId) form.append('gallery_id', String(input.galleryId))
  form.append('auto_gallery', String(input.autoGallery))
  form.append('visibility', input.visibility)
  form.append('is_r18', String(input.isR18))
  form.append('strip_metadata', String(input.stripMetadata))
  form.append('dedup', String(input.dedup))

  const res = await api.post('/api/gallery/artworks/upload-archive', form, {
    ...galleryReqConfig,
    headers: { 'Content-Type': 'multipart/form-data' },
    onUploadProgress: input.onProgress
      ? (event) => {
          input.onProgress?.(event.loaded, event.total ?? 0)
        }
      : undefined,
  })
  const payload = requireServerSuccess(res.data)
  return (payload.data?.results as GalleryUploadResultItem[]) ?? []
}

export async function updateGalleryArtwork(
  id: number,
  input: {
    title?: string
    gallery_id?: number | null
    clear_gallery?: boolean
    visibility?: GalleryVisibility
    is_r18?: boolean
  }
): Promise<GalleryArtwork> {
  const res = await api.patch(
    `/api/gallery/artworks/${id}`,
    input,
    galleryReqConfig
  )
  const payload = requireServerSuccess(res.data)
  return payload.data as GalleryArtwork
}

export async function batchMoveGalleryArtworks(
  ids: number[],
  galleryId: number | null
): Promise<void> {
  const res = await api.post(
    '/api/gallery/artworks/batch-move',
    {
      ids,
      gallery_id: galleryId,
    },
    galleryReqConfig
  )
  requireServerSuccess(res.data)
}

export async function batchDeleteGalleryArtworks(ids: number[]): Promise<void> {
  const res = await api.post(
    '/api/gallery/artworks/batch-delete',
    { ids },
    galleryReqConfig
  )
  requireServerSuccess(res.data)
}

export async function reorderGalleryArtworks(ids: number[]): Promise<void> {
  const res = await api.post(
    '/api/gallery/artworks/reorder',
    { ids },
    galleryReqConfig
  )
  requireServerSuccess(res.data)
}

export async function toggleGalleryArtworkFavorite(
  id: number
): Promise<{ liked: boolean; likes_count: number }> {
  const res = await api.post(
    `/api/gallery/artworks/${id}/favorite`,
    {},
    galleryReqConfig
  )
  const payload = requireServerSuccess(res.data)
  return payload.data as { liked: boolean; likes_count: number }
}

export async function fetchGalleryExtensionMeta(): Promise<GalleryExtensionMeta> {
  const res = await api.get('/api/gallery/extension/meta', galleryReqConfig)
  const payload = requireServerSuccess(res.data)
  return payload.data as GalleryExtensionMeta
}

export async function fetchGalleryExtensionTokens(): Promise<GalleryExtensionTokensResponse> {
  const res = await api.get('/api/gallery/extension/tokens', galleryReqConfig)
  const payload = requireServerSuccess(res.data)
  return payload.data as GalleryExtensionTokensResponse
}

export async function createGalleryExtensionToken(
  name: string
): Promise<GalleryExtensionCreateTokenResponse> {
  const res = await api.post(
    '/api/gallery/extension/tokens',
    { name },
    galleryReqConfig
  )
  const payload = requireServerSuccess(res.data)
  return payload.data as GalleryExtensionCreateTokenResponse
}

export async function revokeGalleryExtensionToken(id: number): Promise<void> {
  const res = await api.delete(
    `/api/gallery/extension/tokens/${id}`,
    galleryReqConfig
  )
  requireServerSuccess(res.data)
}

export async function revokeAllGalleryExtensionTokens(): Promise<{
  revoked: number
}> {
  const res = await api.post(
    '/api/gallery/extension/tokens/revoke-all',
    {},
    galleryReqConfig
  )
  const payload = requireServerSuccess(res.data)
  return payload.data as { revoked: number }
}
