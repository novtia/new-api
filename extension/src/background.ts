import { t } from './i18n'
import {
  isPngBytes,
  isWebPBytes,
  parseStrictNovelAIMetadata,
  sha256Hex,
  toExactBytesBuffer,
} from './novelai-meta'
import {
  DEFAULT_LIMITS,
  DEFAULT_SETTINGS,
  type DownloadResponse,
  type ExistingMatch,
  type ExtCollection,
  type ExtLimits,
  type ExtMessage,
  type ExtSettings,
  type InspectResponse,
  type ParsedNovelAIMeta,
  type PublicContentConfig,
  type RecentUploadEntry,
  type TestConnectionResponse,
  type UploadResponse,
  type Visibility,
} from './types'
import { isAllowedServerUrl, isLoopbackHostname, isSafeMediaFetchUrl } from './url-resolve'

const STORAGE_KEY = 'moyan_gallery_ext_settings'
const COLLECTIONS_CACHE_KEY = 'moyan_gallery_ext_collections'
const LRU_MAX_ENTRIES = 16
const LRU_MAX_BYTES = 64 * 1024 * 1024
const NEG_CACHE_MAX_ENTRIES = 256
const NEG_CACHE_TTL_MS = 5 * 60 * 1000
const CHECK_CACHE_MAX_ENTRIES = 256
const CHECK_CACHE_TTL_MS = 60 * 1000

interface CachedAsset {
  url: string
  bytes: Uint8Array
  filename: string
  sha256: string
  meta: ParsedNovelAIMeta
  sizeBytes: number
  at: number
}

interface SharedFetchEntry {
  controller: AbortController
  promise: Promise<FetchMediaOutcome>
  refs: number
}

const lruCache = new Map<string, CachedAsset>()
let lruTotalBytes = 0

const negativeCache = new Map<string, number>()
const checkCache = new Map<string, { existing: ExistingMatch | null; expiresAt: number }>()
const inFlightFetches = new Map<string, SharedFetchEntry>()
const activeInspectTargets = new Map<string, { url: string; released: boolean }>()

let cachedSettingsMem: ExtSettings | null = null
let cachedCollectionsMem: ExtCollection[] | null = null

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return
  if (STORAGE_KEY in changes) {
    cachedSettingsMem = null
    checkCache.clear()
  }
  if (COLLECTIONS_CACHE_KEY in changes) {
    cachedCollectionsMem = null
  }
})

interface FetchMediaOutcome {
  ok: boolean
  reason?: string
  bytes?: Uint8Array
  resolvedUrl?: string
  aborted?: boolean
}

function normalizeSettings(raw: unknown): ExtSettings {
  const obj = raw && typeof raw === 'object' ? (raw as Partial<ExtSettings>) : {}
  const limitsObj = obj.limits && typeof obj.limits === 'object' ? obj.limits : DEFAULT_LIMITS
  return {
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_SETTINGS.enabled,
    serverUrl: typeof obj.serverUrl === 'string' && obj.serverUrl.trim() ? obj.serverUrl.trim() : DEFAULT_SETTINGS.serverUrl,
    token: typeof obj.token === 'string' ? obj.token.trim() : '',
    defaultGalleryId: typeof obj.defaultGalleryId === 'number' && obj.defaultGalleryId > 0 ? obj.defaultGalleryId : null,
    defaultVisibility: obj.defaultVisibility === 'private' ? 'private' : 'public',
    parseStealth: typeof obj.parseStealth === 'boolean' ? obj.parseStealth : DEFAULT_SETTINGS.parseStealth,
    enableDedup: typeof obj.enableDedup === 'boolean' ? obj.enableDedup : DEFAULT_SETTINGS.enableDedup,
    dedupScope: obj.dedupScope === 'public' ? 'public' : 'owner',
    autoDetectR18: typeof obj.autoDetectR18 === 'boolean' ? obj.autoDetectR18 : DEFAULT_SETTINGS.autoDetectR18,
    disabledHosts: Array.isArray(obj.disabledHosts)
      ? obj.disabledHosts.filter((h): h is string => typeof h === 'string' && Boolean(h.trim()))
      : [...DEFAULT_SETTINGS.disabledHosts],
    limits: {
      max_file_bytes:
        typeof limitsObj.max_file_bytes === 'number' && limitsObj.max_file_bytes > 0
          ? limitsObj.max_file_bytes
          : DEFAULT_LIMITS.max_file_bytes,
      max_image_pixels:
        typeof limitsObj.max_image_pixels === 'number' && limitsObj.max_image_pixels > 0
          ? limitsObj.max_image_pixels
          : DEFAULT_LIMITS.max_image_pixels,
      max_image_edge:
        typeof limitsObj.max_image_edge === 'number' && limitsObj.max_image_edge > 0
          ? limitsObj.max_image_edge
          : DEFAULT_LIMITS.max_image_edge,
    },
    siteOrigin: typeof obj.siteOrigin === 'string' ? obj.siteOrigin : DEFAULT_SETTINGS.siteOrigin,
    recentUploads: Array.isArray(obj.recentUploads) ? obj.recentUploads.slice(0, 10) : [],
  }
}

async function loadSettings(): Promise<ExtSettings> {
  if (cachedSettingsMem) return cachedSettingsMem
  const data = await chrome.storage.local.get(STORAGE_KEY)
  cachedSettingsMem = normalizeSettings(data[STORAGE_KEY])
  return cachedSettingsMem
}

async function saveSettingsPatch(patch: Partial<ExtSettings>): Promise<ExtSettings> {
  const current = await loadSettings()
  const next = normalizeSettings({ ...current, ...patch })
  cachedSettingsMem = next
  await chrome.storage.local.set({ [STORAGE_KEY]: next })
  return next
}

async function loadCachedCollections(): Promise<ExtCollection[]> {
  if (cachedCollectionsMem) return cachedCollectionsMem
  const data = await chrome.storage.local.get(COLLECTIONS_CACHE_KEY)
  const raw = data[COLLECTIONS_CACHE_KEY]
  if (!Array.isArray(raw)) {
    cachedCollectionsMem = []
    return cachedCollectionsMem
  }
  cachedCollectionsMem = raw.filter(
    (c): c is ExtCollection =>
      Boolean(c) &&
      typeof c === 'object' &&
      typeof (c as ExtCollection).id === 'number' &&
      typeof (c as ExtCollection).name === 'string' &&
      ((c as ExtCollection).visibility === 'public' || (c as ExtCollection).visibility === 'private')
  )
  return cachedCollectionsMem
}

async function saveCachedCollections(cols: ExtCollection[]): Promise<void> {
  cachedCollectionsMem = cols
  await chrome.storage.local.set({ [COLLECTIONS_CACHE_KEY]: cols })
}

function lruGet(url: string): CachedAsset | null {
  const entry = lruCache.get(url)
  if (!entry) return null
  lruCache.delete(url)
  lruCache.set(url, entry)
  return entry
}

function lruSet(entry: CachedAsset): void {
  const existing = lruCache.get(entry.url)
  if (existing) {
    lruTotalBytes -= existing.sizeBytes
    lruCache.delete(entry.url)
  }
  if (entry.sizeBytes > LRU_MAX_BYTES) return
  while (lruCache.size >= LRU_MAX_ENTRIES || lruTotalBytes + entry.sizeBytes > LRU_MAX_BYTES) {
    const oldestKey = lruCache.keys().next().value
    if (oldestKey === undefined) break
    const oldest = lruCache.get(oldestKey)
    if (oldest) lruTotalBytes -= oldest.sizeBytes
    lruCache.delete(oldestKey)
  }
  lruCache.set(entry.url, entry)
  lruTotalBytes += entry.sizeBytes
}

function isNegativeCached(url: string): boolean {
  const expiresAt = negativeCache.get(url)
  if (expiresAt === undefined) return false
  if (Date.now() > expiresAt) {
    negativeCache.delete(url)
    return false
  }
  return true
}

function setNegativeCache(url: string): void {
  if (negativeCache.size >= NEG_CACHE_MAX_ENTRIES) {
    const oldestKey = negativeCache.keys().next().value
    if (oldestKey !== undefined) negativeCache.delete(oldestKey)
  }
  negativeCache.set(url, Date.now() + NEG_CACHE_TTL_MS)
}

function isDevLoopbackAllowed(settings: ExtSettings): boolean {
  try {
    const parsed = new URL(settings.serverUrl)
    return parsed.protocol === 'http:' && isLoopbackHostname(parsed.hostname)
  } catch {
    return false
  }
}

function shouldAbortContentType(contentType: string): boolean {
  const lower = contentType.toLowerCase().split(';')[0]?.trim() ?? ''
  if (!lower) return false
  if (lower === 'image/png' || lower === 'image/webp' || lower === 'application/octet-stream') return false
  if (lower.startsWith('image/') || lower.startsWith('text/') || lower.startsWith('video/')) return true
  return false
}

async function fetchImageBytesSingle(
  url: string,
  maxBytes: number,
  allowLoopback: boolean,
  signal: AbortSignal
): Promise<FetchMediaOutcome & { httpStatus?: number }> {
  if (!isSafeMediaFetchUrl(url, allowLoopback)) {
    return { ok: false, reason: 'blocked_url' }
  }
  let res: Response
  try {
    res = await fetch(url, {
      method: 'GET',
      credentials: 'omit',
      signal,
    })
  } catch (err) {
    if (signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
      return { ok: false, aborted: true, reason: 'aborted' }
    }
    return { ok: false, reason: 'network_error' }
  }
  if (!res.ok) {
    return { ok: false, reason: `http_${res.status}`, httpStatus: res.status }
  }
  const ct = res.headers.get('content-type') ?? ''
  if (shouldAbortContentType(ct)) {
    await res.body?.cancel().catch(() => {})
    return { ok: false, reason: 'unsupported_type' }
  }
  const contentLength = Number(res.headers.get('content-length') ?? '0')
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await res.body?.cancel().catch(() => {})
    return { ok: false, reason: 'too_large' }
  }
  if (!res.body) {
    return { ok: false, reason: 'empty_body' }
  }
  const reader = res.body.getReader()
  const hasKnownLen = Number.isFinite(contentLength) && contentLength > 0 && contentLength <= maxBytes
  let prealloc = hasKnownLen ? new Uint8Array(contentLength) : null
  const chunks: Uint8Array[] = []
  const head = new Uint8Array(12)
  let total = 0
  let headFilled = 0
  let sniffed = false
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      const nextTotal = total + value.byteLength
      if (nextTotal > maxBytes) {
        await reader.cancel().catch(() => {})
        return { ok: false, reason: 'too_large' }
      }
      if (!sniffed) {
        const take = Math.min(12 - headFilled, value.byteLength)
        head.set(value.subarray(0, take), headFilled)
        headFilled += take
        if (headFilled >= 12) {
          sniffed = true
          if (!isPngBytes(head) && !isWebPBytes(head)) {
            await reader.cancel().catch(() => {})
            return { ok: false, reason: 'unsupported_magic' }
          }
        }
      }
      if (prealloc && nextTotal <= prealloc.byteLength) {
        prealloc.set(value, total)
      } else {
        if (prealloc) {
          if (total > 0) chunks.push(prealloc.subarray(0, total))
          prealloc = null
        }
        chunks.push(value)
      }
      total = nextTotal
    }
  } catch (err) {
    if (signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
      return { ok: false, aborted: true, reason: 'aborted' }
    }
    return { ok: false, reason: 'stream_error' }
  }
  if (total < 12) {
    return { ok: false, reason: 'too_small' }
  }
  if (prealloc) {
    return {
      ok: true,
      bytes: total === prealloc.byteLength ? prealloc : prealloc.subarray(0, total),
      resolvedUrl: url,
    }
  }
  if (chunks.length === 1 && chunks[0]) {
    return { ok: true, bytes: chunks[0], resolvedUrl: url }
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const ch of chunks) {
    out.set(ch, offset)
    offset += ch.byteLength
  }
  return { ok: true, bytes: out, resolvedUrl: url }
}

function acquireSharedFetch(
  url: string,
  fallbackUrl: string | undefined,
  maxBytes: number,
  allowLoopback: boolean
): Promise<FetchMediaOutcome> {
  const existing = inFlightFetches.get(url)
  if (existing) {
    existing.refs += 1
    return existing.promise
  }
  const controller = new AbortController()
  const entry: SharedFetchEntry = {
    controller,
    refs: 1,
    promise: (async (): Promise<FetchMediaOutcome> => {
      const primary = await fetchImageBytesSingle(url, maxBytes, allowLoopback, controller.signal)
      if (primary.ok || primary.aborted) return primary
      if (fallbackUrl && fallbackUrl !== url && (primary.httpStatus === 403 || primary.httpStatus === 404)) {
        return fetchImageBytesSingle(fallbackUrl, maxBytes, allowLoopback, controller.signal)
      }
      return primary
    })().finally(() => {
      inFlightFetches.delete(url)
    }),
  }
  inFlightFetches.set(url, entry)
  return entry.promise
}

function releaseSharedFetch(url: string): void {
  const entry = inFlightFetches.get(url)
  if (!entry) return
  entry.refs = Math.max(0, entry.refs - 1)
  if (entry.refs === 0) {
    entry.controller.abort()
    inFlightFetches.delete(url)
  }
}

async function apiFetch(
  settings: ExtSettings,
  path: string,
  init: RequestInit
): Promise<{ ok: boolean; status: number; payload: Record<string, unknown> | null }> {
  const check = isAllowedServerUrl(settings.serverUrl)
  if (!check.ok || !settings.token) {
    return { ok: false, status: 401, payload: null }
  }
  const headers = new Headers(init.headers)
  headers.set('Authorization', `Bearer ${settings.token}`)
  const res = await fetch(`${check.origin}${path}`, {
    ...init,
    headers,
    credentials: 'omit',
  })
  let payload: Record<string, unknown> | null = null
  try {
    payload = (await res.json()) as Record<string, unknown>
  } catch {
    payload = null
  }
  return { ok: res.ok && payload?.success === true, status: res.status, payload }
}

async function syncCollectionsFromServer(settings: ExtSettings): Promise<ExtCollection[]> {
  if (!settings.token) return []
  try {
    const res = await apiFetch(settings, '/api/gallery/ext/collections', { method: 'GET' })
    if (!res.ok) return loadCachedCollections()
    const data = res.payload?.data as { items?: ExtCollection[] } | undefined
    const items = Array.isArray(data?.items) ? data.items : []
    await saveCachedCollections(items)
    return items
  } catch {
    return loadCachedCollections()
  }
}

function setCheckCache(key: string, existing: ExistingMatch | null): void {
  if (checkCache.size >= CHECK_CACHE_MAX_ENTRIES) {
    const oldest = checkCache.keys().next().value
    if (oldest !== undefined) checkCache.delete(oldest)
  }
  checkCache.set(key, { existing, expiresAt: Date.now() + CHECK_CACHE_TTL_MS })
}

async function checkExistingHash(settings: ExtSettings, sha256: string): Promise<ExistingMatch | null> {
  if (!settings.token || !settings.enableDedup) return null
  const cacheKey = `${settings.dedupScope}:${sha256}`
  const hit = checkCache.get(cacheKey)
  if (hit && Date.now() <= hit.expiresAt) {
    return hit.existing
  }
  try {
    const res = await apiFetch(settings, '/api/gallery/ext/check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hashes: [sha256],
        dedup_scope: settings.dedupScope,
      }),
    })
    if (!res.ok) return null
    const data = res.payload?.data as { existing?: ExistingMatch[] } | undefined
    const match = Array.isArray(data?.existing) ? data.existing[0] ?? null : null
    setCheckCache(cacheKey, match)
    return match
  } catch {
    return null
  }
}

async function appendRecentUpload(entry: RecentUploadEntry): Promise<void> {
  const settings = await loadSettings()
  const next = [entry, ...settings.recentUploads].slice(0, 10)
  await saveSettingsPatch({ recentUploads: next })
}

async function handleInspect(msg: Extract<ExtMessage, { type: 'INSPECT' }>): Promise<InspectResponse> {
  const settings = await loadSettings()
  if (!settings.enabled) return { matched: false, reason: 'disabled' }

  const cached = lruGet(msg.url)
  if (cached) {
    const existing = await checkExistingHash(settings, cached.sha256)
    const collections = await loadCachedCollections()
    return {
      matched: true,
      url: msg.url,
      filename: cached.filename,
      sizeBytes: cached.sizeBytes,
      sha256: cached.sha256,
      meta: cached.meta,
      existing,
      collections,
      defaultGalleryId: settings.defaultGalleryId,
      defaultVisibility: settings.defaultVisibility,
      autoDetectR18: settings.autoDetectR18,
      hasToken: Boolean(settings.token),
    }
  }

  if (isNegativeCached(msg.url)) {
    return { matched: false, reason: 'negative_cached' }
  }

  const targetState = { url: msg.url, released: false }
  activeInspectTargets.set(msg.requestId, targetState)
  let outcome: FetchMediaOutcome
  try {
    outcome = await acquireSharedFetch(
      msg.url,
      msg.fallbackUrl,
      settings.limits.max_file_bytes,
      isDevLoopbackAllowed(settings)
    )
  } finally {
    activeInspectTargets.delete(msg.requestId)
    if (!targetState.released) {
      targetState.released = true
      releaseSharedFetch(msg.url)
    }
  }
  if (!outcome.ok || !outcome.bytes) {
    if (!outcome.aborted && outcome.reason !== 'network_error') {
      setNegativeCache(msg.url)
    }
    return { matched: false, reason: outcome.reason }
  }

  const filename = msg.filename || 'artwork.png'
  const parsed = await parseStrictNovelAIMetadata(outcome.bytes, filename, {
    parseStealth: settings.parseStealth,
    maxPixels: settings.limits.max_image_pixels,
  })
  if (!parsed.meta) {
    setNegativeCache(msg.url)
    return { matched: false, reason: parsed.stealthNoiseWarning ? 'stealth_warning' : 'not_novelai' }
  }

  const hash = await sha256Hex(outcome.bytes)
  lruSet({
    url: msg.url,
    bytes: outcome.bytes,
    filename,
    sha256: hash,
    meta: parsed.meta,
    sizeBytes: outcome.bytes.byteLength,
    at: Date.now(),
  })

  const [existing, collections] = await Promise.all([
    checkExistingHash(settings, hash),
    loadCachedCollections(),
  ])
  return {
    matched: true,
    url: msg.url,
    filename,
    sizeBytes: outcome.bytes.byteLength,
    sha256: hash,
    meta: parsed.meta,
    existing,
    stealthNoiseWarning: parsed.stealthNoiseWarning,
    collections,
    defaultGalleryId: settings.defaultGalleryId,
    defaultVisibility: settings.defaultVisibility,
    autoDetectR18: settings.autoDetectR18,
    hasToken: Boolean(settings.token),
  }
}

async function handleUpload(msg: Extract<ExtMessage, { type: 'UPLOAD' }>): Promise<UploadResponse> {
  const settings = await loadSettings()
  if (!settings.token) {
    return { ok: false, status: 'error', authFailed: true, message: t('errTokenRequired', '请先在插件弹窗中填写访问令牌。') }
  }
  let bytes: Uint8Array | undefined
  let filename = msg.filename || 'artwork.png'

  const cached = lruGet(msg.url)
  let sha256 = cached?.sha256 ?? ''
  if (cached) {
    bytes = cached.bytes
    filename = cached.filename || filename
  } else {
    // MV3 Service Worker may have been killed and restarted; re-fetch and re-verify bytes.
    const refetched = await acquireSharedFetch(
      msg.url,
      msg.fallbackUrl,
      settings.limits.max_file_bytes,
      isDevLoopbackAllowed(settings)
    )
    releaseSharedFetch(msg.url)
    if (!refetched.ok || !refetched.bytes) {
      return { ok: false, status: 'error', message: t('errRefetchFailed', '重新拉取图片失败（$1）。', refetched.reason ?? 'unknown') }
    }
    const verified = await parseStrictNovelAIMetadata(refetched.bytes, filename, {
      parseStealth: settings.parseStealth,
      maxPixels: settings.limits.max_image_pixels,
    })
    if (!verified.meta) {
      return { ok: false, status: 'skipped', message: t('errNotNovelAI', '非 NovelAI 元数据图片。') }
    }
    bytes = refetched.bytes
    sha256 = await sha256Hex(bytes)
  }

  const form = new FormData()
  const mime = isWebPBytes(bytes) ? 'image/webp' : 'image/png'
  form.append('file', new Blob([toExactBytesBuffer(bytes)], { type: mime }), filename)
  if (msg.galleryId && msg.galleryId > 0) {
    form.append('gallery_id', String(msg.galleryId))
  }
  form.append('visibility', msg.visibility)
  form.append('is_r18', String(msg.isR18))
  form.append('dedup', String(settings.enableDedup))
  form.append('dedup_scope', settings.dedupScope)
  if (msg.sourcePath) {
    form.append('source_path', msg.sourcePath.slice(0, 500))
  }

  let res: { ok: boolean; status: number; payload: Record<string, unknown> | null }
  try {
    res = await apiFetch(settings, '/api/gallery/ext/upload', {
      method: 'POST',
      body: form,
    })
  } catch {
    return { ok: false, status: 'error', message: t('errNetworkUpload', '上传时发生网络错误。') }
  }

  if (res.status === 401 || res.status === 403) {
    const serverMsg = typeof res.payload?.message === 'string' ? res.payload.message : t('errTokenRejected', '访问令牌无效或已吊销。')
    return { ok: false, status: 'error', authFailed: true, message: serverMsg }
  }

  if (res.status === 404 && msg.galleryId && msg.galleryId === settings.defaultGalleryId) {
    await saveSettingsPatch({ defaultGalleryId: null })
    await syncCollectionsFromServer(settings)
    return {
      ok: false,
      status: 'error',
      clearedDefaultGallery: true,
      message: t('errGalleryDeleted', '目标图库已不存在，默认图库已重置为「未分类」。'),
    }
  }

  if (!res.ok) {
    const serverMsg = typeof res.payload?.message === 'string' ? res.payload.message : t('errUploadHttp', '上传失败（HTTP $1）', String(res.status))
    return { ok: false, status: 'error', message: serverMsg }
  }

  const data = res.payload?.data as {
    result?: {
      status?: UploadResponse['status']
      message?: string
      artwork?: { id?: number; title?: string; effective_visibility?: Visibility }
    }
  } | undefined
  const result = data?.result
  const status = result?.status ?? 'error'
  const artworkId = result?.artwork?.id
  const visibility = result?.artwork?.effective_visibility
  const title = result?.artwork?.title || filename

  if (status === 'created' || status === 'dup' || status === 'skipped') {
    if ((status === 'created' || status === 'dup') && sha256) {
      setCheckCache(`${settings.dedupScope}:${sha256}`, {
        sha256,
        artwork_id: artworkId ?? 0,
        visibility: visibility ?? msg.visibility,
      })
    }
    await appendRecentUpload({
      title,
      filename,
      status,
      artworkId,
      visibility,
      at: Date.now(),
      message: result?.message,
    })
  }

  return {
    ok: status === 'created' || status === 'dup',
    status,
    message: result?.message,
    artworkId,
    visibility,
  }
}

function sanitizeDownloadFilename(raw: string): string {
  const cleaned = raw
    .replace(/[\r\n\x00-\x1f<>:"/\\|?*]+/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/^[\s._]+|[\s.]+$/g, '')
    .slice(0, 120)
  return cleaned || 'artwork.png'
}

async function handleDownload(msg: Extract<ExtMessage, { type: 'DOWNLOAD' }>): Promise<DownloadResponse> {
  const settings = await loadSettings()
  const allowLoopback = isDevLoopbackAllowed(settings)
  const filename = sanitizeDownloadFilename(msg.filename || 'artwork.png')
  const candidates = [msg.url]
  if (msg.fallbackUrl && msg.fallbackUrl !== msg.url) {
    candidates.push(msg.fallbackUrl)
  }
  for (const candidate of candidates) {
    if (!isSafeMediaFetchUrl(candidate, allowLoopback)) continue
    try {
      const downloadId = await chrome.downloads.download({
        url: candidate,
        filename,
        saveAs: false,
        conflictAction: 'uniquify',
      })
      if (typeof downloadId === 'number' && downloadId >= 0) {
        return { ok: true, downloadId }
      }
    } catch {
      // Retry fallback URL if available.
    }
  }
  return { ok: false, message: t('downloadFailedMsg', '下载失败。') }
}

async function handleTestConnection(): Promise<TestConnectionResponse> {
  const settings = await loadSettings()
  const urlCheck = isAllowedServerUrl(settings.serverUrl)
  if (!urlCheck.ok) {
    return { ok: false, status: 0, message: urlCheck.reason }
  }
  if (!settings.token) {
    return { ok: false, status: 401, message: t('errTokenRequired', '请先在插件弹窗中填写访问令牌。') }
  }
  let res: { ok: boolean; status: number; payload: Record<string, unknown> | null }
  try {
    res = await apiFetch(settings, '/api/gallery/ext/me', { method: 'GET' })
  } catch {
    return { ok: false, status: 0, message: t('errServerUnreachable', '无法连接到服务器。') }
  }
  if (!res.ok) {
    const serverMsg = typeof res.payload?.message === 'string' ? res.payload.message : `HTTP ${res.status}`
    return { ok: false, status: res.status, message: serverMsg }
  }
  const data = res.payload?.data as {
    user?: { display_name?: string; username?: string }
    limits?: ExtLimits
    site_origin?: string
  } | undefined
  const limits = data?.limits ?? DEFAULT_LIMITS
  const siteOrigin = typeof data?.site_origin === 'string' && data.site_origin ? data.site_origin : urlCheck.origin
  await saveSettingsPatch({ limits, siteOrigin })
  const collections = await syncCollectionsFromServer(settings)
  return {
    ok: true,
    status: res.status,
    user: {
      display_name: data?.user?.display_name ?? '',
      username: data?.user?.username ?? '',
    },
    collections,
    limits,
    siteOrigin,
  }
}

async function handleGetPublicConfig(): Promise<PublicContentConfig> {
  const [settings, collections] = await Promise.all([loadSettings(), loadCachedCollections()])
  return {
    enabled: settings.enabled,
    disabledHosts: settings.disabledHosts,
    siteOrigin: settings.siteOrigin,
    hasToken: Boolean(settings.token),
    defaultGalleryId: settings.defaultGalleryId,
    defaultVisibility: settings.defaultVisibility,
    autoDetectR18: settings.autoDetectR18,
    collections,
  }
}

chrome.runtime.onMessage.addListener((rawMessage, _sender, sendResponse) => {
  const msg = rawMessage as ExtMessage | undefined
  if (!msg || typeof msg !== 'object' || !('type' in msg)) return false

  if (msg.type === 'ABORT_INSPECT') {
    const target = activeInspectTargets.get(msg.requestId)
    if (target && !target.released) {
      target.released = true
      activeInspectTargets.delete(msg.requestId)
      releaseSharedFetch(target.url)
    }
    sendResponse({ ok: true })
    return false
  }

  let task: Promise<unknown>
  switch (msg.type) {
    case 'INSPECT':
      task = handleInspect(msg)
      break
    case 'UPLOAD':
      task = handleUpload(msg)
      break
    case 'DOWNLOAD':
      task = handleDownload(msg)
      break
    case 'TEST_CONNECTION':
      task = handleTestConnection()
      break
    case 'REFRESH_COLLECTIONS':
      task = loadSettings().then(syncCollectionsFromServer).then((collections) => ({ collections }))
      break
    case 'GET_PUBLIC_CONFIG':
      task = handleGetPublicConfig()
      break
    default:
      return false
  }

  void task
    .then((result) => sendResponse(result))
    .catch(() => sendResponse({ ok: false, matched: false, status: 'error', message: t('errInternal', '插件内部错误。') }))
  return true
})
