export type Visibility = 'public' | 'private'
export type DedupScope = 'owner' | 'public'

export interface NovelAICharacter {
  name: string
  pos?: string
  prompt: string
}

export interface ParsedNovelAIMeta {
  sourceFormat: 'png_text' | 'png_stealth' | 'webp_exif'
  model: string
  steps: number | null
  scale: number | null
  cfgRescale: number | null
  sampler: string
  noiseSchedule: string
  seed: string
  prompt: string
  undesired: string
  artists: string[]
  characters: NovelAICharacter[]
  autoR18Hint: boolean
}

export interface ExtCollection {
  id: number
  name: string
  visibility: Visibility
}

export interface ExtLimits {
  max_file_bytes: number
  max_image_pixels: number
  max_image_edge: number
}

export interface ExistingMatch {
  sha256: string
  artwork_id: number
  visibility: Visibility
}

export interface RecentUploadEntry {
  title: string
  filename: string
  status: 'created' | 'dup' | 'skipped' | 'error'
  artworkId?: number
  visibility?: Visibility
  at: number
  message?: string
}

export interface ExtSettings {
  enabled: boolean
  serverUrl: string
  token: string
  defaultGalleryId: number | null
  defaultVisibility: Visibility
  parseStealth: boolean
  enableDedup: boolean
  dedupScope: DedupScope
  autoDetectR18: boolean
  disabledHosts: string[]
  limits: ExtLimits
  siteOrigin: string
  recentUploads: RecentUploadEntry[]
}

export const DEFAULT_SERVER_URL = 'https://moyan.ink'
export const DEFAULT_LIMITS: ExtLimits = {
  max_file_bytes: 20 * 1024 * 1024,
  max_image_pixels: 40_000_000,
  max_image_edge: 8192,
}

export const DEFAULT_SETTINGS: ExtSettings = {
  enabled: true,
  serverUrl: DEFAULT_SERVER_URL,
  token: '',
  defaultGalleryId: null,
  defaultVisibility: 'public',
  parseStealth: true,
  enableDedup: true,
  dedupScope: 'owner',
  autoDetectR18: true,
  disabledHosts: ['moyan.ink'],
  limits: DEFAULT_LIMITS,
  siteOrigin: 'https://moyan.ink',
  recentUploads: [],
}

export interface InspectRequest {
  type: 'INSPECT'
  requestId: string
  url: string
  fallbackUrl?: string
  filename?: string
}

export interface AbortInspectRequest {
  type: 'ABORT_INSPECT'
  requestId: string
}

export interface UploadRequest {
  type: 'UPLOAD'
  url: string
  fallbackUrl?: string
  filename: string
  galleryId: number | null
  visibility: Visibility
  isR18: boolean
  sourcePath?: string
}

export interface DownloadRequest {
  type: 'DOWNLOAD'
  url: string
  fallbackUrl?: string
  filename: string
}

export interface TestConnectionRequest {
  type: 'TEST_CONNECTION'
}

export interface GetPublicConfigRequest {
  type: 'GET_PUBLIC_CONFIG'
}

export interface RefreshCollectionsRequest {
  type: 'REFRESH_COLLECTIONS'
}

export type ExtMessage =
  | InspectRequest
  | AbortInspectRequest
  | UploadRequest
  | DownloadRequest
  | TestConnectionRequest
  | GetPublicConfigRequest
  | RefreshCollectionsRequest

export interface PublicContentConfig {
  enabled: boolean
  disabledHosts: string[]
  siteOrigin: string
  hasToken: boolean
  defaultGalleryId: number | null
  defaultVisibility: Visibility
  autoDetectR18: boolean
  collections: ExtCollection[]
}

export type InspectResponse =
  | { matched: false; reason?: string }
  | {
      matched: true
      url: string
      filename: string
      sizeBytes: number
      sha256: string
      meta: ParsedNovelAIMeta
      existing: ExistingMatch | null
      stealthNoiseWarning?: boolean
      collections: ExtCollection[]
      defaultGalleryId: number | null
      defaultVisibility: Visibility
      autoDetectR18: boolean
      hasToken: boolean
    }

export interface UploadResponse {
  ok: boolean
  status: 'created' | 'dup' | 'skipped' | 'quota_exceeded' | 'invalid_file' | 'error'
  message?: string
  artworkId?: number
  visibility?: Visibility
  clearedDefaultGallery?: boolean
  authFailed?: boolean
}

export interface DownloadResponse {
  ok: boolean
  downloadId?: number
  message?: string
}

export interface TestConnectionResponse {
  ok: boolean
  status: number
  message?: string
  user?: {
    display_name: string
    username: string
  }
  collections?: ExtCollection[]
  limits?: ExtLimits
  siteOrigin?: string
}
