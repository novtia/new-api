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
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { PanelLeft } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { MoyanPublicLayout } from '@/components/layout'
import { Button } from '@/components/ui/button'
import { useTheme } from '@/context/theme-provider'
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard'
import { handleServerError } from '@/lib/handle-server-error'

import {
  batchDeleteGalleryArtworks,
  batchMoveGalleryArtworks,
  createGalleryCollection,
  deleteGalleryCollection,
  fetchGalleryArtists,
  fetchGalleryArtworks,
  fetchGalleryAuthMe,
  fetchGalleryCollections,
  fetchGalleryQuota,
  galleryQueryKeys,
  isGalleryUnauthorizedError,
  logoutGallery,
  reorderGalleryArtworks,
  startGalleryDiscordLogin,
  toggleGalleryArtworkFavorite,
  updateGalleryArtwork,
  updateGalleryCollection,
  uploadGalleryArchive,
  uploadGalleryImageBatch,
} from './api'
import { ArtworkLightbox } from './components/artwork-lightbox'
import { BatchActionBar } from './components/batch-action-bar'
import { BlockedTagsDialog } from './components/blocked-tags-dialog'
import { CommunityLoginWall } from './components/community-login-wall'
import { ExtensionPanel } from './components/extension-panel'
import { GalleryAuthDialog } from './components/gallery-auth-dialog'
import { GalleryCanvas } from './components/gallery-canvas'
import {
  GalleryFormDialog,
  type GalleryFormValues,
} from './components/gallery-form-dialog'
import { GalleryRail } from './components/gallery-rail'
import { GalleryShortcutsDialog } from './components/gallery-shortcuts-dialog'
import { GallerySearchBox, GalleryTopbar } from './components/gallery-topbar'
import { HoverInspector } from './components/hover-inspector'
import { UploadDialog } from './components/upload-dialog'
import {
  UploadQueuePanel,
  type UploadJobStatus,
  type UploadQueueJob,
} from './components/upload-queue-panel'
import {
  GALLERY_BLUR_R18_KEY,
  GALLERY_META_FILTERS,
  GALLERY_PAGE_SIZE,
  GALLERY_RATIO_FILTERS,
} from './constants'
import './gallery.css'
import {
  loadGalleryBlockedTags,
  saveGalleryBlockedTags,
} from './lib/blocked-tags'
import { detectR18Hint, parsePngPreviewBuffer } from './lib/png-meta'
import {
  buildGalleryProgressKey,
  loadGalleryReadingProgress,
  saveGalleryReadingProgress,
  type GalleryReadingProgress,
} from './lib/reading-progress'
import { extractZipImagesClient, gatherDroppedFiles } from './lib/zip-extract'
import type {
  GalleryArtwork,
  GalleryArtworksResponse,
  GalleryCollection,
  GalleryLayoutMode,
  GalleryQueryParams,
  GallerySortMode,
  GalleryVisibility,
  PendingUploadItem,
} from './types'

const HOVER_DWELL_MS = 200

function loadBlurR18Preference(): boolean {
  if (typeof window === 'undefined') return true
  try {
    const saved = window.localStorage.getItem(GALLERY_BLUR_R18_KEY)
    return saved === null ? true : saved === 'true'
  } catch {
    return true
  }
}

function readImageDimensions(url: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    const img = new Image()
    img.addEventListener('load', () => {
      resolve({ width: img.naturalWidth || 0, height: img.naturalHeight || 0 })
    })
    img.addEventListener('error', () => resolve({ width: 0, height: 0 }))
    img.src = url
  })
}

function loadInitialGalleryScope(): string {
  if (typeof window === 'undefined') return 'all'
  try {
    return new URLSearchParams(window.location.search).get('tab') === 'extension'
      ? 'extension'
      : 'all'
  } catch {
    return 'all'
  }
}

export function GalleryPage() {
  const { t } = useTranslation()
  const { copyToClipboard } = useCopyToClipboard()
  const queryClient = useQueryClient()
  const { setDefaultThemeOverride } = useTheme()

  const [authDialogOpen, setAuthDialogOpen] = useState(false)
  const [authErrorMessage, setAuthErrorMessage] = useState('')
  const [signingIn, setSigningIn] = useState(false)
  const [blockedTagsOpen, setBlockedTagsOpen] = useState(false)
  const [blockedTagsState, setBlockedTagsState] = useState<{
    userId: number
    tags: string[]
  } | null>(null)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)

  useEffect(() => {
    setDefaultThemeOverride('light')
    const prevTitle = document.title
    document.title = 'moyan.ink — Gallery'
    return () => {
      setDefaultThemeOverride(null)
      document.title = prevTitle
    }
  }, [setDefaultThemeOverride])

  const [railOpen, setRailOpen] = useState(true)
  const [mobileRailOpen, setMobileRailOpen] = useState(false)
  const [activeScope, setActiveScopeState] = useState(loadInitialGalleryScope)
  const isExtensionView = activeScope === 'extension'
  const setActiveScope = useCallback((next: string) => {
    setActiveScopeState(next)
    if (next === 'extension') {
      setPinned(false)
      setInspected(null)
      setLightboxId(null)
      setLightboxOriginRect(null)
    }
    if (typeof window === 'undefined') return
    try {
      const url = new URL(window.location.href)
      if (next === 'extension') {
        url.searchParams.set('tab', 'extension')
      } else {
        url.searchParams.delete('tab')
      }
      window.history.replaceState(null, '', url.pathname + url.search + url.hash)
    } catch {
      // Ignore history API restrictions.
    }
  }, [])
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [filterModels, setFilterModels] = useState<string[]>([])
  const [filterRatios, setFilterRatios] = useState<string[]>([])
  const [filterMeta, setFilterMeta] = useState<string[]>([])
  const [filterArtists, setFilterArtists] = useState<string[]>([])
  const [layout, setLayout] = useState<GalleryLayoutMode>('smart')
  const [density, setDensity] = useState(6)
  const [sort, setSort] = useState<GallerySortMode>('custom')
  const [randomSalt, setRandomSalt] = useState('nai')
  const [blurR18, setBlurR18] = useState<boolean>(loadBlurR18Preference)
  const [revealedIds, setRevealedIds] = useState<Set<number>>(() => new Set())
  const [showBadges, setShowBadges] = useState(false)
  const [followPopup, setFollowPopup] = useState(true)
  const [batchMode, setBatchMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set())

  const [inspected, setInspected] = useState<{
    id: number
    rect: DOMRect
  } | null>(null)
  const [pinned, setPinned] = useState(false)
  const [lightboxId, setLightboxId] = useState<number | null>(null)
  const [lightboxOriginRect, setLightboxOriginRect] = useState<DOMRect | null>(
    null
  )

  const [uploadOpen, setUploadOpen] = useState(false)
  const [uploadTargetGalleryId, setUploadTargetGalleryId] = useState<
    number | null
  >(null)
  const [uploadVisibility, setUploadVisibility] =
    useState<GalleryVisibility>('public')
  const [uploadForceR18, setUploadForceR18] = useState(false)
  const [uploadAutoCreate, setUploadAutoCreate] = useState(true)
  const [uploadPreserveMeta, setUploadPreserveMeta] = useState(true)
  const [uploadDedup, setUploadDedup] = useState(true)
  const [uploadQueue, setUploadQueue] = useState<PendingUploadItem[]>([])
  const [uploadJobs, setUploadJobs] = useState<UploadQueueJob[]>([])
  const [queuePaused, setQueuePaused] = useState(false)
  const pendingJobsRef = useRef<UploadQueueJob[]>([])
  const workerRunningRef = useRef(false)
  const cancelledJobIdsRef = useRef<Set<string>>(new Set())
  const [globalDragActive, setGlobalDragActive] = useState(false)
  const dragDepthRef = useRef(0)
  const internalDragRef = useRef(false)

  const [galleryFormOpen, setGalleryFormOpen] = useState(false)
  const [editingGallery, setEditingGallery] =
    useState<GalleryCollection | null>(null)
  const [pendingDeleteGallery, setPendingDeleteGallery] =
    useState<GalleryCollection | null>(null)
  const [pendingDeleteArtwork, setPendingDeleteArtwork] =
    useState<GalleryArtwork | null>(null)
  const [confirmBatchDeleteOpen, setConfirmBatchDeleteOpen] = useState(false)

  const hoverShowTimerRef = useRef<number | null>(null)
  const hoverHideTimerRef = useRef<number | null>(null)
  const hoverTargetRef = useRef<{ id: number; rect: DOMRect } | null>(null)
  const hoverOverPopupRef = useRef(false)
  const lastPointerPosRef = useRef<{ x: number; y: number } | null>(null)
  const pinnedRef = useRef(false)
  const inspectedRef = useRef<{ id: number; rect: DOMRect } | null>(null)
  pinnedRef.current = pinned
  inspectedRef.current = inspected
  const lastSelectedIdRef = useRef<number | null>(null)
  const activeCollectionRef = useRef<GalleryCollection | null>(null)

  const hoverBlocked =
    isExtensionView ||
    lightboxId != null ||
    uploadOpen ||
    galleryFormOpen ||
    authDialogOpen ||
    blockedTagsOpen ||
    shortcutsOpen ||
    pendingDeleteArtwork != null ||
    pendingDeleteGallery != null ||
    confirmBatchDeleteOpen

  const clearHoverShowTimer = useCallback(() => {
    if (hoverShowTimerRef.current != null) {
      window.clearTimeout(hoverShowTimerRef.current)
      hoverShowTimerRef.current = null
    }
  }, [])

  const scheduleHoverDwell = useCallback((targetId?: number) => {
    if (hoverShowTimerRef.current != null) {
      window.clearTimeout(hoverShowTimerRef.current)
      hoverShowTimerRef.current = null
    }
    if (pinnedRef.current || hoverOverPopupRef.current) return
    hoverShowTimerRef.current = window.setTimeout(() => {
      hoverShowTimerRef.current = null
      if (pinnedRef.current || hoverOverPopupRef.current) return

      let resolvedId = targetId ?? hoverTargetRef.current?.id ?? null
      let resolvedRect: DOMRect | null = null
      const pos = lastPointerPosRef.current
      if (
        targetId == null &&
        pos &&
        typeof document.elementsFromPoint === 'function'
      ) {
        const topEl = document.elementsFromPoint(pos.x, pos.y)[0]
        const cardEl =
          topEl instanceof HTMLElement
            ? topEl.closest<HTMLElement>('[data-artwork-id]')
            : null
        if (!cardEl) {
          hoverTargetRef.current = null
          return
        }
        const parsedId = Number.parseInt(
          cardEl.getAttribute('data-artwork-id') ?? '',
          10
        )
        if (!Number.isFinite(parsedId)) return
        resolvedId = parsedId
        resolvedRect = cardEl.getBoundingClientRect()
        hoverTargetRef.current = { id: parsedId, rect: resolvedRect }
      }

      if (resolvedId == null) return
      if (hoverTargetRef.current && hoverTargetRef.current.id !== resolvedId) {
        return
      }
      const el =
        resolvedRect == null
          ? document.querySelector<HTMLElement>(
              `[data-artwork-id="${resolvedId}"]`
            )
          : null
      const rect =
        resolvedRect ?? el?.getBoundingClientRect() ?? hoverTargetRef.current?.rect
      if (!rect) return
      setInspected({ id: resolvedId, rect })
    }, HOVER_DWELL_MS)
  }, [])

  useEffect(() => {
    if (hoverBlocked) {
      clearHoverShowTimer()
      hoverTargetRef.current = null
      hoverOverPopupRef.current = false
      return
    }

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return
      const prev = lastPointerPosRef.current
      const moved =
        prev == null || prev.x !== event.clientX || prev.y !== event.clientY
      lastPointerPosRef.current = { x: event.clientX, y: event.clientY }
      if (!moved || pinnedRef.current || hoverOverPopupRef.current) return
      if (hoverTargetRef.current == null) return
      if (inspectedRef.current?.id === hoverTargetRef.current.id) return
      scheduleHoverDwell(hoverTargetRef.current.id)
    }

    const onScroll = (event: Event) => {
      if (
        event.target instanceof Element &&
        event.target.closest('.gal-inspector') != null
      ) {
        return
      }
      if (pinnedRef.current || hoverOverPopupRef.current) return
      clearHoverShowTimer()
      if (inspectedRef.current != null) {
        setInspected(null)
      }
      hoverTargetRef.current = null
      if (lastPointerPosRef.current != null) {
        scheduleHoverDwell()
      }
    }

    window.addEventListener('pointermove', onPointerMove, { passive: true })
    window.addEventListener('scroll', onScroll, { passive: true, capture: true })
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('scroll', onScroll, { capture: true })
      clearHoverShowTimer()
    }
  }, [hoverBlocked, clearHoverShowTimer, scheduleHoverDwell])

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search), 180)
    return () => window.clearTimeout(timer)
  }, [search])

  const [pagesByNumber, setPagesByNumber] = useState<
    Record<number, GalleryArtworksResponse>
  >({})
  const [totalArtworks, setTotalArtworks] = useState(0)
  const [isInitialLoading, setIsInitialLoading] = useState(true)
  const [initialError, setInitialError] = useState<string | null>(null)
  const [isFetchingPages, setIsFetchingPages] = useState(false)
  const [refreshNonce, setRefreshNonce] = useState(0)
  const [restoreTarget, setRestoreTarget] = useState<{
    key: string
    page: number
    artworkId?: number
    scrollY?: number
    nonce: number
  } | null>(null)
  const pagesByNumberRef = useRef<Record<number, GalleryArtworksResponse>>({})
  const totalArtworksRef = useRef(0)
  const generationRef = useRef(0)
  const restoreNonceRef = useRef(0)
  const inFlightPagesRef = useRef<Set<number>>(new Set())
  const pendingQueueRef = useRef<number[]>([])
  const activePageRef = useRef(1)
  const lastLoadedScopeRef = useRef<string | null>(null)

  const authQuery = useQuery({
    queryKey: galleryQueryKeys.auth(),
    queryFn: fetchGalleryAuthMe,
  })
  const authUser = authQuery.data?.user ?? null
  const discordAvailable = authQuery.data?.discord_available ?? true
  const turnstileEnabled = authQuery.data?.turnstile_enabled ?? false
  const turnstileSiteKey = authQuery.data?.turnstile_site_key ?? ''

  const blockedTags = useMemo(() => {
    if (!authUser) return []
    if (blockedTagsState?.userId === authUser.id) return blockedTagsState.tags
    return loadGalleryBlockedTags(authUser.id)
  }, [authUser, blockedTagsState])

  const progressKey = useMemo(
    () =>
      buildGalleryProgressKey({
        scope: activeScope,
        q: debouncedSearch,
        models: filterModels,
        ratios: filterRatios,
        meta: filterMeta,
        artists: filterArtists,
        blockedTags,
        sort,
      }),
    [
      activeScope,
      debouncedSearch,
      filterModels,
      filterRatios,
      filterMeta,
      filterArtists,
      blockedTags,
      sort,
    ]
  )

  const storedProgress = useMemo(() => {
    if (!authUser || !progressKey) return null
    return loadGalleryReadingProgress(authUser.id, progressKey)
  }, [authUser, progressKey])

  const scopeKey = progressKey ?? '__random__'

  const queryParams = useMemo<GalleryQueryParams>(
    () => ({
      scope: activeScope,
      q: debouncedSearch,
      models: filterModels,
      ratios: filterRatios,
      meta: filterMeta,
      artists: filterArtists,
      exclude: blockedTags,
      sort,
      salt: randomSalt,
      page: 1,
      pageSize: GALLERY_PAGE_SIZE,
    }),
    [
      activeScope,
      debouncedSearch,
      filterModels,
      filterRatios,
      filterMeta,
      filterArtists,
      blockedTags,
      sort,
      randomSalt,
    ]
  )

  const quotaQuery = useQuery({
    queryKey: galleryQueryKeys.quota(),
    queryFn: fetchGalleryQuota,
    enabled: Boolean(authUser),
  })
  const collectionsQuery = useQuery({
    queryKey: galleryQueryKeys.collections(),
    queryFn: fetchGalleryCollections,
    enabled: Boolean(authUser),
  })
  const artistsQuery = useQuery({
    queryKey: galleryQueryKeys.artists(),
    queryFn: fetchGalleryArtists,
    enabled: Boolean(authUser),
  })

  const collections = useMemo(
    () => collectionsQuery.data?.items ?? [],
    [collectionsQuery.data?.items]
  )
  const counts = collectionsQuery.data?.counts ?? { all: 0, fav: 0, recent: 0 }
  const artworks = useMemo(() => {
    const orderedPages = Object.values(pagesByNumber).sort(
      (a, b) => a.page - b.page
    )
    const seen = new Set<number>()
    const list: GalleryArtwork[] = []
    for (const page of orderedPages) {
      for (const item of page.items) {
        if (seen.has(item.id)) continue
        seen.add(item.id)
        list.push(item)
      }
    }
    return list
  }, [pagesByNumber])

  const handleReadingProgressChange = useCallback(
    (progress: GalleryReadingProgress) => {
      if (!authUser || !progressKey) return
      saveGalleryReadingProgress(authUser.id, progressKey, progress)
    },
    [authUser, progressKey]
  )

  const handleActivePageChange = useCallback((page: number) => {
    activePageRef.current = page
  }, [])

  const handleRestoreHandled = useCallback((nonce: number) => {
    setRestoreTarget((prev) => (prev && prev.nonce === nonce ? null : prev))
  }, [])

  const pumpPageQueue = useCallback(
    (gen: number) => {
      const maxConcurrent = 3
      while (
        inFlightPagesRef.current.size < maxConcurrent &&
        pendingQueueRef.current.length > 0
      ) {
        const nextPage = pendingQueueRef.current.shift()
        if (nextPage == null) break
        if (
          pagesByNumberRef.current[nextPage] ||
          inFlightPagesRef.current.has(nextPage)
        ) {
          continue
        }
        inFlightPagesRef.current.add(nextPage)
        setIsFetchingPages(true)
        void fetchGalleryArtworks({ ...queryParams, page: nextPage })
          .then((res) => {
            if (generationRef.current !== gen) return
            const nextMap = {
              ...pagesByNumberRef.current,
              [res.page]: res,
            }
            pagesByNumberRef.current = nextMap
            setPagesByNumber(nextMap)
            if (res.total !== totalArtworksRef.current) {
              totalArtworksRef.current = res.total
              setTotalArtworks(res.total)
            }
          })
          .catch((err) => {
            if (generationRef.current === gen) {
              handleServerError(err)
            }
          })
          .finally(() => {
            if (generationRef.current !== gen) return
            inFlightPagesRef.current.delete(nextPage)
            pumpPageQueue(gen)
            if (
              inFlightPagesRef.current.size === 0 &&
              pendingQueueRef.current.length === 0
            ) {
              setIsFetchingPages(false)
            }
          })
      }
    },
    [queryParams]
  )

  const handleEnsurePages = useCallback(
    (pageNums: number[]) => {
      const total = totalArtworksRef.current
      const maxPage =
        total > 0 ? Math.max(1, Math.ceil(total / GALLERY_PAGE_SIZE)) : 1
      const toEnqueue: number[] = []
      for (const raw of pageNums) {
        const p = Math.floor(raw)
        if (p < 1 || p > maxPage) continue
        if (pagesByNumberRef.current[p] || inFlightPagesRef.current.has(p)) {
          continue
        }
        if (!toEnqueue.includes(p)) toEnqueue.push(p)
      }
      if (toEnqueue.length === 0) return

      // Latest-first priority queue capped at 6 so rapid scrollbar dragging always
      // serves the viewport's current pages first instead of stale passed-over pages.
      const remaining = pendingQueueRef.current.filter(
        (p) => !toEnqueue.includes(p)
      )
      pendingQueueRef.current = [...toEnqueue, ...remaining].slice(0, 6)
      pumpPageQueue(generationRef.current)
    },
    [pumpPageQueue]
  )

  // Initial load on auth / filter / scope / sort / invalidation changes.
  useEffect(() => {
    if (!authUser || isExtensionView) return
    const gen = ++generationRef.current
    const isSameScopeRefresh = lastLoadedScopeRef.current === scopeKey
    lastLoadedScopeRef.current = scopeKey
    inFlightPagesRef.current.clear()
    pendingQueueRef.current = []
    setIsFetchingPages(false)
    setInitialError(null)
    if (!isSameScopeRefresh) {
      pagesByNumberRef.current = {}
      totalArtworksRef.current = 0
      setPagesByNumber({})
      setTotalArtworks(0)
      setIsInitialLoading(true)
      activePageRef.current = 1
    }

    const targetPage = isSameScopeRefresh
      ? Math.max(1, activePageRef.current)
      : Math.max(1, storedProgress?.page ?? 1)
    const initialPages =
      targetPage > 1 ? [targetPage - 1, targetPage, targetPage + 1] : [1]

    void Promise.all(
      initialPages.map((page) => fetchGalleryArtworks({ ...queryParams, page }))
    )
      .then(async (fetched) => {
        if (generationRef.current !== gen) return
        const actualTotal = fetched[0]?.total ?? 0
        const actualTotalPages = Math.max(
          1,
          Math.ceil(actualTotal / GALLERY_PAGE_SIZE)
        )
        let resolvedPage = Math.min(targetPage, actualTotalPages)
        let validPages = fetched.filter(
          (res) => res.items.length > 0 || res.page === 1
        )
        if (actualTotal > 0 && validPages.length === 0) {
          resolvedPage = actualTotalPages
          const tailNums =
            actualTotalPages > 1
              ? [actualTotalPages - 1, actualTotalPages]
              : [1]
          const tailFetched = await Promise.all(
            tailNums.map((page) =>
              fetchGalleryArtworks({ ...queryParams, page })
            )
          )
          if (generationRef.current !== gen) return
          validPages = tailFetched.filter(
            (res) => res.items.length > 0 || res.page === 1
          )
        }

        const nextMap: Record<number, GalleryArtworksResponse> = {}
        for (const p of validPages) nextMap[p.page] = p
        pagesByNumberRef.current = nextMap
        totalArtworksRef.current = actualTotal
        setPagesByNumber(nextMap)
        setTotalArtworks(actualTotal)
        setIsInitialLoading(false)

        if (!isSameScopeRefresh) {
          if (
            storedProgress &&
            (resolvedPage > 1 ||
              storedProgress.artworkId != null ||
              (storedProgress.scrollY ?? 0) > 0)
          ) {
            setRestoreTarget({
              key: scopeKey,
              page: resolvedPage,
              artworkId: storedProgress.artworkId,
              scrollY: storedProgress.scrollY,
              nonce: ++restoreNonceRef.current,
            })
          } else {
            setRestoreTarget({
              key: scopeKey,
              page: 1,
              scrollY: 0,
              nonce: ++restoreNonceRef.current,
            })
          }
        }
      })
      .catch((err) => {
        if (generationRef.current !== gen) return
        setIsInitialLoading(false)
        setInitialError(
          err instanceof Error ? err.message : t('Failed to load artworks')
        )
      })
  }, [authUser, isExtensionView, queryParams, scopeKey, storedProgress, refreshNonce, t])

  const activeRestoreTarget =
    restoreTarget != null && restoreTarget.key === scopeKey
      ? restoreTarget
      : null
  const myGalleries = useMemo(
    () =>
      collections.filter(
        (col) => authUser != null && col.owner_id === authUser.id
      ),
    [collections, authUser]
  )

  const invalidateAll = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: galleryQueryKeys.all })
    setRefreshNonce((prev) => prev + 1)
  }, [queryClient])

  const mapDiscordAuthError = useCallback(
    (code: string): string => {
      switch (code) {
        case 'disabled':
          return t('Discord sign-in is currently unavailable.')
        case 'rate_limited':
          return t('Too many requests. Please try again later.')
        case 'state_invalid':
          return t('Sign-in link expired or invalid. Please try again.')
        case 'denied':
          return t('Discord authorization was canceled.')
        case 'discord_error':
          return t('Failed to verify Discord account. Please try again.')
        case 'not_member':
          return t('You must join the community Discord server first.')
        case 'account_too_new':
          return t('Your Discord account is too new to sign in.')
        case 'joined_too_recent':
          return t('You joined the Discord server too recently to sign in.')
        case 'banned':
          return t('This Discord account has been banned from community services.')
        case 'busy':
          return t('Service is busy. Please try again shortly.')
        default:
          return t('Discord sign-in failed. Please try again.')
      }
    },
    [t]
  )

  useEffect(() => {
    if (typeof window === 'undefined' || !window.location.hash) return
    const params = new URLSearchParams(window.location.hash.replace(/^#/, ''))
    const errCode = params.get('auth_error')
    if (!errCode) return
    window.history.replaceState(
      null,
      '',
      window.location.pathname + window.location.search
    )
    const msg = mapDiscordAuthError(errCode)
    setAuthErrorMessage(msg)
    toast.error(msg)
  }, [mapDiscordAuthError])

  const handleGalleryError = useCallback(
    (error: unknown) => {
      if (isGalleryUnauthorizedError(error)) {
        void queryClient.invalidateQueries({ queryKey: galleryQueryKeys.auth() })
        setAuthErrorMessage(t('Please sign in with Discord first.'))
        setAuthDialogOpen(true)
        return
      }
      handleServerError(error)
    },
    [queryClient, t]
  )

  const handleStartDiscordLogin = useCallback(
    async (turnstileToken?: string) => {
      setAuthErrorMessage('')
      setSigningIn(true)
      try {
        const url = await startGalleryDiscordLogin(
          turnstileToken,
          '/novelai/gallery'
        )
        const parsed = new URL(url, window.location.origin)
        if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost') {
          throw new Error('discord_error')
        }
        window.location.assign(parsed.toString())
      } catch (error) {
        setSigningIn(false)
        const code =
          error instanceof Error && error.message ? error.message : 'discord_error'
        const msg = mapDiscordAuthError(code)
        setAuthErrorMessage(msg)
        setAuthDialogOpen(true)
      }
    },
    [mapDiscordAuthError]
  )

  const handleLogout = useCallback(async () => {
    try {
      await logoutGallery()
      setActiveScope('all')
      setSelectedIds(new Set())
      setBatchMode(false)
      invalidateAll()
      toast.success(t('Signed out'))
    } catch (error) {
      handleServerError(error)
    }
  }, [invalidateAll, setActiveScope, t])

  const requireAuth = useCallback((): boolean => {
    if (authUser) return true
    setAuthErrorMessage('')
    setAuthDialogOpen(true)
    return false
  }, [authUser])

  const toggleFilterValue = (
    setter: React.Dispatch<React.SetStateAction<string[]>>,
    value: string
  ) => {
    setter((prev) =>
      prev.includes(value) ? prev.filter((item) => item !== value) : [...prev, value]
    )
  }

  const resetFilters = () => {
    setSearch('')
    setDebouncedSearch('')
    setFilterModels([])
    setFilterRatios([])
    setFilterMeta([])
    setFilterArtists([])
  }

  const ingestEntries = useCallback(
    async (entries: Array<{ file: File; relPath: string }>) => {
      const added: PendingUploadItem[] = []
      for (const entry of entries) {
        const lower = entry.file.name.toLowerCase()
        const topDir = entry.relPath.includes('/')
          ? entry.relPath.split('/')[0] || ''
          : ''

        if (lower.endsWith('.zip')) {
          try {
            const { files, skipped } = await extractZipImagesClient(entry.file)
            for (const item of files) {
              const buf = await item.file.arrayBuffer()
              const meta = parsePngPreviewBuffer(buf, item.file.name)
              const url = URL.createObjectURL(item.file)
              const dims =
                meta.width > 0 && meta.height > 0
                  ? { width: meta.width, height: meta.height }
                  : await readImageDimensions(url)
              added.push({
                id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                kind: 'image',
                file: item.file,
                name: item.file.name,
                previewUrl: url,
                width: dims.width,
                height: dims.height,
                bytes: item.file.size,
                sourcePath: item.sourcePath,
                suggestedGallery: item.suggestedGallery,
                isR18: uploadForceR18 || meta.autoR18Hint,
                hasMetadata: meta.hasMetadata,
                autoR18Hint: meta.autoR18Hint,
              })
            }
            if (skipped > 0) {
              toast.info(t('Skipped {{count}} unsupported archive entries.', { count: skipped }))
            }
          } catch {
            added.push({
              id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              kind: 'archive',
              file: entry.file,
              name: entry.file.name,
              previewUrl: '',
              width: 0,
              height: 0,
              bytes: entry.file.size,
              sourcePath: entry.relPath,
              suggestedGallery: entry.file.name.replace(/\.zip$/i, ''),
              isR18: uploadForceR18,
              hasMetadata: false,
              autoR18Hint: false,
              skippedReason: t('Invalid ZIP archive'),
            })
          }
          continue
        }

        if (lower.endsWith('.tar') || lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
          added.push({
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            kind: 'archive',
            file: entry.file,
            name: entry.file.name,
            previewUrl: '',
            width: 0,
            height: 0,
            bytes: entry.file.size,
            sourcePath: entry.relPath,
            suggestedGallery: entry.file.name.replace(/\.(tar\.gz|tgz|tar)$/i, ''),
            isR18: uploadForceR18,
            hasMetadata: false,
            autoR18Hint: detectR18Hint('', entry.file.name),
          })
          continue
        }

        if (lower.endsWith('.rar') || lower.endsWith('.7z')) {
          added.push({
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            kind: 'archive',
            file: entry.file,
            name: entry.file.name,
            previewUrl: '',
            width: 0,
            height: 0,
            bytes: entry.file.size,
            sourcePath: entry.relPath,
            suggestedGallery: '',
            isR18: false,
            hasMetadata: false,
            autoR18Hint: false,
            skippedReason: t('RAR and 7Z archives are not supported yet'),
          })
          continue
        }

        if (
          entry.file.type.startsWith('image/') ||
          /\.(png|jpe?g|webp|gif)$/i.test(lower)
        ) {
          const buf = await entry.file.arrayBuffer()
          const meta = parsePngPreviewBuffer(buf, entry.file.name)
          const url = URL.createObjectURL(entry.file)
          const dims =
            meta.width > 0 && meta.height > 0
              ? { width: meta.width, height: meta.height }
              : await readImageDimensions(url)
          added.push({
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            kind: 'image',
            file: entry.file,
            name: entry.file.name,
            previewUrl: url,
            width: dims.width,
            height: dims.height,
            bytes: entry.file.size,
            sourcePath: entry.relPath,
            suggestedGallery: topDir,
            isR18: uploadForceR18 || meta.autoR18Hint,
            hasMetadata: meta.hasMetadata,
            autoR18Hint: meta.autoR18Hint,
          })
        }
      }

      if (added.length > 0) {
        setUploadQueue((prev) => [...prev, ...added])
      }
    },
    [uploadForceR18, t]
  )

  const openUploadForGallery = useCallback(
    (galleryId: number | null, visibility?: GalleryVisibility) => {
      if (!requireAuth()) return
      setUploadTargetGalleryId(galleryId)
      if (visibility) {
        setUploadVisibility(visibility)
      }
      setUploadOpen(true)
    },
    [requireAuth]
  )

  const hasActiveUploadJobs = uploadJobs.some(
    (job) => job.status === 'queued' || job.status === 'uploading'
  )

  useEffect(() => {
    if (!hasActiveUploadJobs) return
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [hasActiveUploadJobs])

  const updateUploadJob = useCallback(
    (jobId: string, updater: (job: UploadQueueJob) => UploadQueueJob) => {
      setUploadJobs((prev) =>
        prev.map((job) => (job.id === jobId ? updater(job) : job))
      )
    },
    []
  )

  const pumpUploadQueue = useCallback(async () => {
    if (workerRunningRef.current) return
    workerRunningRef.current = true
    setQueuePaused(false)
    try {
      while (pendingJobsRef.current.length > 0) {
        const job = pendingJobsRef.current.shift()
        if (!job || cancelledJobIdsRef.current.has(job.id)) {
          if (job) cancelledJobIdsRef.current.delete(job.id)
          continue
        }

        let createdCount = 0
        let failedCount = 0
        let dupCount = 0
        let firstError: unknown = null
        let completedItems = 0
        let completedBytes = 0
        const { totalItems, totalBytes } = job

        const reportProgress = (inFlightBytes: number, finished = false) => {
          const clampedBytes = Math.min(
            totalBytes,
            Math.max(0, completedBytes + inFlightBytes)
          )
          const rawPct =
            totalBytes > 0
              ? (clampedBytes / totalBytes) * 100
              : (completedItems / Math.max(1, totalItems)) * 100
          const nextPercent = finished
            ? 100
            : Math.min(99, Math.max(0, Math.round(rawPct)))
          updateUploadJob(job.id, (prev) => ({
            ...prev,
            status: finished ? prev.status : 'uploading',
            percent: finished ? 100 : Math.max(prev.percent, nextPercent),
            processedItems: completedItems,
            uploadedBytes: finished
              ? totalBytes
              : Math.max(prev.uploadedBytes, clampedBytes),
            createdCount,
            dupCount,
            failedCount,
          }))
        }

        updateUploadJob(job.id, (prev) => ({ ...prev, status: 'uploading' }))

        const imageItems = job.items.filter((it) => it.kind === 'image')
        const archiveItems = job.items.filter((it) => it.kind === 'archive')

        // Chunk image uploads (max 40 files and 40 MiB per request) so large
        // folders/ZIPs stay within rate limits and body size caps.
        const maxBatchFiles = 40
        const maxBatchBytes = 40 * 1024 * 1024
        const imageBatches: PendingUploadItem[][] = []
        let currentBatch: PendingUploadItem[] = []
        let currentBatchBytes = 0
        for (const item of imageItems) {
          if (
            currentBatch.length > 0 &&
            (currentBatch.length >= maxBatchFiles ||
              currentBatchBytes + item.bytes > maxBatchBytes)
          ) {
            imageBatches.push(currentBatch)
            currentBatch = []
            currentBatchBytes = 0
          }
          currentBatch.push(item)
          currentBatchBytes += item.bytes
        }
        if (currentBatch.length > 0) imageBatches.push(currentBatch)

        let abortedForAuth = false
        for (const batch of imageBatches) {
          const batchBytes = batch.reduce((acc, b) => acc + b.bytes, 0)
          try {
            const results = await uploadGalleryImageBatch({
              items: batch.map((item) => ({
                file: item.file,
                autoGalleryName:
                  job.autoCreateGallery && job.targetGalleryId == null
                    ? item.suggestedGallery
                    : undefined,
                sourcePath: item.sourcePath,
                isR18: item.isR18,
              })),
              galleryId: job.targetGalleryId,
              visibility: job.visibility,
              stripMetadata: !job.preserveMetadata,
              dedup: job.dedup,
              onProgress: (loaded, total) => {
                const ratio = total > 0 ? Math.min(1, loaded / total) : 0
                reportProgress(Math.round(ratio * batchBytes))
              },
            })

            let batchCreated = 0
            for (let i = 0; i < batch.length; i += 1) {
              const res = results[i]
              if (res?.status === 'created') {
                createdCount += 1
                batchCreated += 1
              } else if (res?.status === 'dup') {
                dupCount += 1
              } else {
                failedCount += 1
              }
            }
            if (batchCreated > 0) {
              invalidateAll()
            }
          } catch (error) {
            failedCount += batch.length
            if (firstError === null) firstError = error
            if (isGalleryUnauthorizedError(error)) {
              abortedForAuth = true
              break
            }
          }
          completedItems += batch.length
          completedBytes += batchBytes
          reportProgress(0)
        }

        if (!abortedForAuth) {
          for (const item of archiveItems) {
            try {
              const results = await uploadGalleryArchive({
                file: item.file,
                galleryId: job.targetGalleryId,
                autoGallery: job.autoCreateGallery,
                visibility: job.visibility,
                isR18: item.isR18,
                stripMetadata: !job.preserveMetadata,
                dedup: job.dedup,
                onProgress: (loaded, total) => {
                  const ratio = total > 0 ? Math.min(1, loaded / total) : 0
                  reportProgress(Math.round(ratio * item.bytes))
                },
              })

              const itemCreated = results.filter((r) => r.status === 'created').length
              const itemDups = results.filter((r) => r.status === 'dup').length
              const itemErrors = results.filter(
                (r) =>
                  r.status === 'error' ||
                  r.status === 'invalid_file' ||
                  r.status === 'quota_exceeded'
              )
              createdCount += itemCreated
              dupCount += itemDups
              failedCount += itemErrors.length
              if (itemCreated > 0) {
                invalidateAll()
              }
            } catch (error) {
              failedCount += 1
              if (firstError === null) firstError = error
              if (isGalleryUnauthorizedError(error)) {
                abortedForAuth = true
                break
              }
            }
            completedItems += 1
            completedBytes += item.bytes
            reportProgress(0)
          }
        }

        let finalStatus: UploadJobStatus = 'done'
        if (abortedForAuth || (failedCount > 0 && createdCount === 0 && dupCount === 0)) {
          finalStatus = 'error'
        } else if (failedCount > 0) {
          finalStatus = 'partial'
        }
        const errorMessage =
          firstError instanceof Error ? firstError.message : undefined
        updateUploadJob(job.id, (prev) => ({
          ...prev,
          status: finalStatus,
          percent: abortedForAuth ? prev.percent : 100,
          processedItems: completedItems,
          uploadedBytes: abortedForAuth ? prev.uploadedBytes : totalBytes,
          createdCount,
          dupCount,
          failedCount,
          errorMessage,
          items: [],
        }))

        if (abortedForAuth) {
          setQueuePaused(pendingJobsRef.current.length > 0)
          if (firstError !== null) handleGalleryError(firstError)
          break
        }

        invalidateAll()
        if (firstError !== null) {
          handleGalleryError(firstError)
        }
        if (createdCount > 0) {
          const dupSuffix =
            dupCount > 0
              ? ` · ${t('{{count}} duplicates skipped', { count: dupCount })}`
              : ''
          toast.success(
            `${job.targetLabel}: ${t('Uploaded {{count}} artworks', { count: createdCount })}${dupSuffix}`
          )
        } else if (dupCount > 0 && failedCount === 0) {
          toast.info(
            `${job.targetLabel}: ${t('All selected files were duplicates and skipped.')}`
          )
        }
      }
    } finally {
      workerRunningRef.current = false
    }
  }, [handleGalleryError, invalidateAll, t, updateUploadJob])

  const handleConfirmUpload = () => {
    const runnable = uploadQueue.filter((it) => !it.skippedReason)
    if (runnable.length === 0) return

    const totalItems = runnable.length
    const totalBytes = runnable.reduce((acc, it) => acc + it.bytes, 0)
    let targetLabel = t('Uncategorized')
    if (uploadTargetGalleryId != null) {
      targetLabel =
        myGalleries.find((g) => g.id === uploadTargetGalleryId)?.name ??
        t('Gallery')
    } else if (uploadAutoCreate) {
      targetLabel = t('Auto gallery')
    }

    // Revoke preview URLs immediately so queuing multiple large galleries does not leak memory.
    for (const item of uploadQueue) {
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl)
    }

    const job: UploadQueueJob = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      targetGalleryId: uploadTargetGalleryId,
      targetLabel,
      visibility: uploadVisibility,
      autoCreateGallery: uploadAutoCreate,
      preserveMetadata: uploadPreserveMeta,
      dedup: uploadDedup,
      items: runnable.map((item) => ({ ...item, previewUrl: '' })),
      status: 'queued',
      percent: 0,
      processedItems: 0,
      totalItems,
      uploadedBytes: 0,
      totalBytes,
      createdCount: 0,
      dupCount: 0,
      failedCount: 0,
      createdAt: Date.now(),
    }

    setUploadQueue([])
    setUploadOpen(false)
    pendingJobsRef.current.push(job)
    setUploadJobs((prev) => [...prev, job])
    toast.info(
      t('Queued {{count}} items for {{target}}', {
        count: totalItems,
        target: targetLabel,
      })
    )
    void pumpUploadQueue()
  }

  const gallerySaveMutation = useMutation({
    mutationFn: (values: GalleryFormValues) =>
      editingGallery
        ? updateGalleryCollection(editingGallery.id, values)
        : createGalleryCollection(values),
    onSuccess: (saved) => {
      toast.success(editingGallery ? t('Gallery updated') : t('Gallery created'))
      setGalleryFormOpen(false)
      setEditingGallery(null)
      setActiveScope(String(saved.id))
      invalidateAll()
    },
    onError: (error) => handleGalleryError(error),
  })

  const galleryDeleteMutation = useMutation({
    mutationFn: (id: number) => deleteGalleryCollection(id),
    onSuccess: (_, id) => {
      toast.success(t('Gallery deleted'))
      setPendingDeleteGallery(null)
      if (activeScope === String(id)) setActiveScope('all')
      invalidateAll()
    },
    onError: (error) => handleGalleryError(error),
  })

  const favoriteMutation = useMutation({
    mutationFn: (id: number) => toggleGalleryArtworkFavorite(id),
    onSuccess: (res) => {
      toast.success(res.liked ? t('Added to favorites') : t('Removed from favorites'))
      invalidateAll()
    },
    onError: (error) => handleGalleryError(error),
  })

  const updateArtworkMutation = useMutation({
    mutationFn: (payload: {
      id: number
      data: Parameters<typeof updateGalleryArtwork>[1]
    }) => updateGalleryArtwork(payload.id, payload.data),
    onSuccess: () => {
      toast.success(t('Artwork updated'))
      invalidateAll()
    },
    onError: (error) => handleGalleryError(error),
  })

  const batchMoveMutation = useMutation({
    mutationFn: (payload: { ids: number[]; galleryId: number | null }) =>
      batchMoveGalleryArtworks(payload.ids, payload.galleryId),
    onSuccess: () => {
      toast.success(t('Artworks moved'))
      setSelectedIds(new Set())
      invalidateAll()
    },
    onError: (error) => handleGalleryError(error),
  })

  const batchDeleteMutation = useMutation({
    mutationFn: (ids: number[]) => batchDeleteGalleryArtworks(ids),
    onSuccess: (_, ids) => {
      toast.success(t('Artworks removed'))
      setConfirmBatchDeleteOpen(false)
      setPendingDeleteArtwork(null)
      setSelectedIds(new Set())
      if (lightboxId != null && ids.includes(lightboxId)) {
        setLightboxId(null)
        setLightboxOriginRect(null)
      }
      if (inspected != null && ids.includes(inspected.id)) {
        setPinned(false)
        setInspected(null)
      }
      invalidateAll()
    },
    onError: (error) => handleGalleryError(error),
  })

  const canManageArtwork = useCallback(
    (art: GalleryArtwork): boolean =>
      authUser != null &&
      (art.owner_id === authUser.id ||
        (authUser.is_admin && art.effective_visibility === 'public')),
    [authUser]
  )

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set())
    setBatchMode(false)
    lastSelectedIdRef.current = null
  }, [])

  const selectAllArtworks = useCallback(() => {
    if (artworks.length === 0) return
    setBatchMode(true)
    setSelectedIds(new Set(artworks.map((a) => a.id)))
    lastSelectedIdRef.current = artworks.at(-1)?.id ?? null
  }, [artworks])

  const toggleSelectOne = useCallback((artId: number) => {
    setBatchMode(true)
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(artId)) next.delete(artId)
      else next.add(artId)
      return next
    })
    lastSelectedIdRef.current = artId
  }, [])

  const selectRangeTo = useCallback(
    (targetId: number) => {
      const anchorId = lastSelectedIdRef.current ?? targetId
      const fromIdx = artworks.findIndex((a) => a.id === anchorId)
      const toIdx = artworks.findIndex((a) => a.id === targetId)
      if (fromIdx < 0 || toIdx < 0) {
        toggleSelectOne(targetId)
        return
      }
      const start = Math.min(fromIdx, toIdx)
      const end = Math.max(fromIdx, toIdx)
      setBatchMode(true)
      setSelectedIds((prev) => {
        const next = new Set(prev)
        for (let i = start; i <= end; i += 1) {
          const item = artworks[i]
          if (item) next.add(item.id)
        }
        return next
      })
      lastSelectedIdRef.current = targetId
    },
    [artworks, toggleSelectOne]
  )

  const triggerDownload = useCallback((art: GalleryArtwork) => {
    const a = document.createElement('a')
    a.href = art.download_url
    a.download = art.original_filename
    document.body.appendChild(a)
    a.click()
    a.remove()
  }, [])

  const handleToggleBlurR18 = useCallback(() => {
    setBlurR18((prev) => {
      const next = !prev
      if (next) setRevealedIds(new Set())
      try {
        window.localStorage.setItem(GALLERY_BLUR_R18_KEY, String(next))
      } catch {
        /* ignore storage failures */
      }
      toast.info(next ? t('R18 artworks blurred') : t('Showing all R18 artworks'))
      return next
    })
  }, [t])

  useEffect(() => {
    const isFileDrag = (event: DragEvent) =>
      lightboxId == null &&
      !internalDragRef.current &&
      [...(event.dataTransfer?.types ?? [])].includes('Files')

    const onDragStart = () => {
      internalDragRef.current = true
      dragDepthRef.current = 0
      setGlobalDragActive(false)
    }
    const onDragEnd = () => {
      internalDragRef.current = false
      dragDepthRef.current = 0
      setGlobalDragActive(false)
    }
    const onWindowBlur = () => {
      internalDragRef.current = false
      dragDepthRef.current = 0
      setGlobalDragActive(false)
    }
    const onDragEnter = (event: DragEvent) => {
      if (isExtensionView || !isFileDrag(event)) return
      event.preventDefault()
      dragDepthRef.current += 1
      setGlobalDragActive(true)
    }
    const onDragOver = (event: DragEvent) => {
      if (!isExtensionView && isFileDrag(event)) event.preventDefault()
    }
    const onDragLeave = (event: DragEvent) => {
      if (isExtensionView || !isFileDrag(event)) return
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
      if (dragDepthRef.current === 0) setGlobalDragActive(false)
    }
    const onDrop = (event: DragEvent) => {
      if (isExtensionView) return
      const shouldHandle = isFileDrag(event) && event.dataTransfer != null
      internalDragRef.current = false
      dragDepthRef.current = 0
      setGlobalDragActive(false)
      if (!shouldHandle || !event.dataTransfer) return
      event.preventDefault()
      const currentCol = activeCollectionRef.current
      const targetId = currentCol?.editable ? currentCol.id : null
      const targetVis = currentCol?.editable ? currentCol.visibility : undefined
      if (!requireAuth()) return
      openUploadForGallery(targetId, targetVis)
      void gatherDroppedFiles(event.dataTransfer).then(ingestEntries)
    }
    const onPaste = (event: ClipboardEvent) => {
      if (isExtensionView) return
      const target = document.activeElement as HTMLElement | null
      if (target && /INPUT|TEXTAREA/.test(target.tagName)) return
      const items = [...(event.clipboardData?.items ?? [])]
      const files = items
        .filter((item) => item.type.startsWith('image/'))
        .map((item) => item.getAsFile())
        .filter((f): f is File => f !== null)
      if (files.length === 0) return
      const currentCol = activeCollectionRef.current
      const targetId = currentCol?.editable ? currentCol.id : null
      const targetVis = currentCol?.editable ? currentCol.visibility : undefined
      if (!requireAuth()) return
      openUploadForGallery(targetId, targetVis)
      void ingestEntries(
        files.map((file, idx) => ({
          file,
          relPath: file.name || `pasted_${Date.now()}_${idx}.png`,
        }))
      )
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const target = document.activeElement as HTMLElement | null
      const inField =
        target != null &&
        (/INPUT|TEXTAREA|SELECT/.test(target.tagName) || target.isContentEditable)
      const modalOpen =
        uploadOpen ||
        galleryFormOpen ||
        authDialogOpen ||
        blockedTagsOpen ||
        pendingDeleteArtwork != null ||
        pendingDeleteGallery != null ||
        confirmBatchDeleteOpen

      if (event.key === 'Escape') {
        if (lightboxId != null || modalOpen) return
        if (shortcutsOpen) {
          setShortcutsOpen(false)
          return
        }
        if (selectedIds.size > 0 || batchMode) {
          clearSelection()
          return
        }
        clearHoverShowTimer()
        hoverTargetRef.current = null
        setPinned(false)
        setInspected(null)
        return
      }
      if (inField || lightboxId != null || modalOpen || isExtensionView) return

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
        event.preventDefault()
        selectAllArtworks()
        return
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return

      if (event.key === '?' || (event.key === '/' && event.shiftKey)) {
        event.preventDefault()
        setShortcutsOpen((prev) => !prev)
        return
      }
      const lower = event.key.toLowerCase()
      if (lower === 'b') {
        event.preventDefault()
        handleToggleBlurR18()
        return
      }
      const currentArt = inspected
        ? artworks.find((a) => a.id === inspected.id) ?? null
        : null
      if (lower === 'p' && inspected != null) {
        event.preventDefault()
        setPinned((prev) => !prev)
      } else if (lower === 'f' && currentArt) {
        event.preventDefault()
        if (!requireAuth()) return
        favoriteMutation.mutate(currentArt.id)
      } else if (lower === 'c' && currentArt?.prompt) {
        const sel = window.getSelection()?.toString() ?? ''
        if (!sel) {
          event.preventDefault()
          void copyToClipboard(currentArt.prompt)
        }
      } else if (lower === 'd' && currentArt) {
        event.preventDefault()
        triggerDownload(currentArt)
      } else if (lower === 'r' && currentArt && canManageArtwork(currentArt)) {
        event.preventDefault()
        updateArtworkMutation.mutate({
          id: currentArt.id,
          data: { is_r18: !currentArt.is_r18 },
        })
      } else if (
        event.key === 'Enter' &&
        currentArt &&
        !(target && /BUTTON|A|ARTICLE/.test(target.tagName))
      ) {
        event.preventDefault()
        const el = document.querySelector<HTMLElement>(
          `[data-artwork-id="${currentArt.id}"]`
        )
        setPinned(false)
        setInspected(null)
        setLightboxOriginRect(el?.getBoundingClientRect() ?? null)
        setLightboxId(currentArt.id)
      } else if (event.key === 'Delete' || event.key === 'Backspace') {
        if (selectedIds.size > 0) {
          const canDeleteAny = artworks.some(
            (a) => selectedIds.has(a.id) && canManageArtwork(a)
          )
          if (canDeleteAny) {
            event.preventDefault()
            setConfirmBatchDeleteOpen(true)
          }
        } else if (currentArt && canManageArtwork(currentArt)) {
          event.preventDefault()
          setPendingDeleteArtwork(currentArt)
        }
      }
    }

    window.addEventListener('dragstart', onDragStart)
    window.addEventListener('dragend', onDragEnd)
    window.addEventListener('blur', onWindowBlur)
    window.addEventListener('dragenter', onDragEnter)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onDrop)
    window.addEventListener('paste', onPaste)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('dragstart', onDragStart)
      window.removeEventListener('dragend', onDragEnd)
      window.removeEventListener('blur', onWindowBlur)
      window.removeEventListener('dragenter', onDragEnter)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onDrop)
      window.removeEventListener('paste', onPaste)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [
    isExtensionView,
    requireAuth,
    openUploadForGallery,
    ingestEntries,
    lightboxId,
    uploadOpen,
    galleryFormOpen,
    authDialogOpen,
    blockedTagsOpen,
    pendingDeleteArtwork,
    pendingDeleteGallery,
    confirmBatchDeleteOpen,
    shortcutsOpen,
    selectedIds,
    batchMode,
    inspected,
    artworks,
    clearHoverShowTimer,
    clearSelection,
    selectAllArtworks,
    handleToggleBlurR18,
    favoriteMutation,
    updateArtworkMutation,
    copyToClipboard,
    triggerDownload,
    canManageArtwork,
  ])

  const inspectedArtwork = inspected
    ? artworks.find((a) => a.id === inspected.id) ?? null
    : null
  const lightboxIndex =
    lightboxId != null ? artworks.findIndex((a) => a.id === lightboxId) : -1
  const lightboxArtwork = lightboxIndex >= 0 ? artworks[lightboxIndex] ?? null : null

  const activeCollection = collections.find((c) => String(c.id) === activeScope) ?? null
  activeCollectionRef.current = activeCollection
  let scopeTitle = t('All artworks')
  if (activeScope === 'fav') scopeTitle = t('Favorites')
  else if (activeScope === 'recent') scopeTitle = t('Recent uploads')
  else if (activeScope === 'extension') scopeTitle = t('Browser extension')
  else if (activeCollection) scopeTitle = activeCollection.name

  const activeFilterTokens: Array<{
    key: string
    label: string
    onRemove: () => void
  }> = [
    ...filterModels.map((m) => ({
      key: `m:${m}`,
      label: m,
      onRemove: () => toggleFilterValue(setFilterModels, m),
    })),
    ...filterRatios.map((r) => ({
      key: `r:${r}`,
      label: t(
        GALLERY_RATIO_FILTERS.find((x) => x.key === r)?.labelKey ?? r
      ),
      onRemove: () => toggleFilterValue(setFilterRatios, r),
    })),
    ...filterMeta.map((m) => ({
      key: `x:${m}`,
      label: t(GALLERY_META_FILTERS.find((x) => x.key === m)?.labelKey ?? m),
      onRemove: () => toggleFilterValue(setFilterMeta, m),
    })),
    ...filterArtists.map((a) => ({
      key: `a:${a}`,
      label: a,
      onRemove: () => toggleFilterValue(setFilterArtists, a),
    })),
  ]

  const findCollection = (id: number | null) =>
    id != null ? collections.find((c) => c.id === id) ?? null : null

  const handleSelectArtistFromMeta = (artist: string) => {
    setFilterArtists((prev) =>
      prev.includes(artist) ? prev : [...prev, artist]
    )
    setLightboxId(null)
    setLightboxOriginRect(null)
    toast.info(t('Filtered by artist: {{artist}}', { artist }))
  }

  const handleReorder = (srcId: number, dstId: number, before: boolean) => {
    if (!requireAuth()) return
    const ordered = [...artworks]
    const srcIdx = ordered.findIndex((a) => a.id === srcId)
    if (srcIdx < 0) return
    const [moved] = ordered.splice(srcIdx, 1)
    if (!moved) return
    const dstIdx = ordered.findIndex((a) => a.id === dstId)
    if (dstIdx < 0) return
    ordered.splice(before ? dstIdx : dstIdx + 1, 0, moved)
    void reorderGalleryArtworks(ordered.map((a) => a.id))
      .then(() => {
        setSort('custom')
        invalidateAll()
      })
      .catch((error) => handleGalleryError(error))
  }

  if (authQuery.isLoading) {
    return (
      <div className='gallery-shell bg-background min-h-svh w-full' aria-busy='true' />
    )
  }

  if (!authUser) {
    return (
      <CommunityLoginWall
        discordAvailable={discordAvailable}
        turnstileEnabled={turnstileEnabled}
        turnstileSiteKey={turnstileSiteKey}
        signingIn={signingIn}
        errorMessage={authErrorMessage}
        onStartLogin={(token) => void handleStartDiscordLogin(token)}
      />
    )
  }

  return (
    <MoyanPublicLayout
      leftContent={
        <Button
          type='button'
          variant='ghost'
          size='icon'
          className='size-8 shrink-0 rounded-lg text-muted-foreground hover:bg-muted/60 hover:text-foreground'
          aria-label={t('Toggle gallery sidebar')}
          aria-pressed={railOpen}
          onClick={() => {
            if (window.innerWidth <= 768) {
              setMobileRailOpen((prev) => !prev)
            } else {
              setRailOpen((prev) => !prev)
            }
          }}
        >
          <PanelLeft className='size-4' aria-hidden='true' />
        </Button>
      }
      scrolledCenterContent={
        isExtensionView ? null : (
          <GallerySearchBox
            compact
            search={search}
            filterModels={filterModels}
            filterRatios={filterRatios}
            filterMeta={filterMeta}
            filterArtists={filterArtists}
            availableArtists={artistsQuery.data ?? []}
            onSearchChange={setSearch}
            onToggleModel={(v) => toggleFilterValue(setFilterModels, v)}
            onToggleRatio={(v) => toggleFilterValue(setFilterRatios, v)}
            onToggleMeta={(v) => toggleFilterValue(setFilterMeta, v)}
            onToggleArtist={(v) => toggleFilterValue(setFilterArtists, v)}
            onResetFilters={resetFilters}
          />
        )
      }
    >
      <div className='gallery-shell min-h-svh'>
        <div className='mx-auto w-full max-w-[1320px] px-4 pt-20 pb-24 sm:px-6 lg:px-8'>
          <GalleryTopbar
            authUser={authUser}
            signingIn={signingIn}
            hideSearch={isExtensionView}
            search={search}
            filterModels={filterModels}
            filterRatios={filterRatios}
            filterMeta={filterMeta}
            filterArtists={filterArtists}
            availableArtists={artistsQuery.data ?? []}
            onSearchChange={setSearch}
            onToggleModel={(v) => toggleFilterValue(setFilterModels, v)}
            onToggleRatio={(v) => toggleFilterValue(setFilterRatios, v)}
            onToggleMeta={(v) => toggleFilterValue(setFilterMeta, v)}
            onToggleArtist={(v) => toggleFilterValue(setFilterArtists, v)}
            onResetFilters={resetFilters}
            onOpenUpload={() => {
              const currentGal = activeCollection?.editable ? activeCollection.id : null
              const currentVis = activeCollection?.editable
                ? activeCollection.visibility
                : undefined
              openUploadForGallery(currentGal, currentVis)
            }}
            onSignIn={() => {
              if (discordAvailable && !turnstileEnabled) {
                void handleStartDiscordLogin()
                return
              }
              setAuthErrorMessage('')
              setAuthDialogOpen(true)
            }}
            onSignOut={() => void handleLogout()}
          />

          <div className='mt-5 flex min-h-0 items-start gap-6 max-md:gap-0'>
            <GalleryRail
              open={railOpen}
              mobileOpen={mobileRailOpen}
              activeScope={activeScope}
              counts={counts}
              collections={collections}
              currentUserId={authUser?.id ?? null}
              quota={quotaQuery.data ?? null}
              blurR18={blurR18}
              onCloseMobile={() => setMobileRailOpen(false)}
              onSelectScope={setActiveScope}
              onNewGallery={() => {
                if (!requireAuth()) return
                setEditingGallery(null)
                setGalleryFormOpen(true)
              }}
              onEditGallery={(col) => {
                setEditingGallery(col)
                setGalleryFormOpen(true)
              }}
              onDeleteGallery={(col) => setPendingDeleteGallery(col)}
              onDropArtworkToGallery={(artworkId, galleryId) => {
                if (!requireAuth()) return
                updateArtworkMutation.mutate({
                  id: artworkId,
                  data: { gallery_id: galleryId },
                })
              }}
              onDropFilesToGallery={(dataTransfer, galleryId) => {
                const targetCol = collections.find((c) => c.id === galleryId)
                openUploadForGallery(
                  galleryId,
                  targetCol?.visibility
                )
                void gatherDroppedFiles(dataTransfer).then(ingestEntries)
              }}
            />

            <main className='min-w-0 flex-1'>
              {isExtensionView ? (
                <ExtensionPanel onAuthError={handleGalleryError} />
              ) : (
              <GalleryCanvas
                scopeTitle={scopeTitle}
                scopeIsPrivate={activeCollection?.visibility === 'private'}
                pagesByNumber={pagesByNumber}
                artworks={artworks}
                total={totalArtworks}
                pageSize={GALLERY_PAGE_SIZE}
                progressKey={progressKey}
                restoreTarget={activeRestoreTarget}
                isFetchingPages={isFetchingPages}
                myGalleries={myGalleries}
                isLoading={isInitialLoading}
                isError={initialError != null}
                errorMessage={initialError ?? undefined}
                onEnsurePages={handleEnsurePages}
                onActivePageChange={handleActivePageChange}
                onRestoreHandled={handleRestoreHandled}
                onReadingProgressChange={handleReadingProgressChange}
              layout={layout}
              density={density}
              sort={sort}
              blurR18={blurR18}
              showBadges={showBadges}
              followPopup={followPopup}
              batchMode={batchMode}
              blockedTagCount={blockedTags.length}
              revealedIds={revealedIds}
              selectedIds={selectedIds}
              inspectedId={inspected?.id ?? null}
              activeFilterTokens={activeFilterTokens}
              canManageArtwork={canManageArtwork}
              onRetry={() => setRefreshNonce((prev) => prev + 1)}
              onResetFilters={resetFilters}
              onOpenUpload={() => openUploadForGallery(null)}
              onLayoutChange={setLayout}
              onDensityChange={setDensity}
              onSortChange={(next) => {
                setSort(next)
                if (next === 'random') setRandomSalt(String(Date.now()))
              }}
              onToggleBlurR18={handleToggleBlurR18}
              onToggleBadges={() => setShowBadges((prev) => !prev)}
              onToggleFollowPopup={() => setFollowPopup((prev) => !prev)}
              onToggleBatchMode={() => {
                setBatchMode((prev) => {
                  if (prev) {
                    setSelectedIds(new Set())
                    lastSelectedIdRef.current = null
                  }
                  return !prev
                })
              }}
              onOpenBlockedTags={() => setBlockedTagsOpen(true)}
              onOpenShortcuts={() => setShortcutsOpen(true)}
              onContextMenuOpen={() => {
                clearHoverShowTimer()
                if (hoverHideTimerRef.current) {
                  window.clearTimeout(hoverHideTimerRef.current)
                  hoverHideTimerRef.current = null
                }
                hoverTargetRef.current = null
                if (!pinned) setInspected(null)
              }}
              onHoverStart={(art, rect) => {
                if (pinned && inspected != null && inspected.id !== art.id) return
                if (hoverBlocked) return
                if (inspected?.id === art.id) {
                  if (hoverHideTimerRef.current) {
                    window.clearTimeout(hoverHideTimerRef.current)
                    hoverHideTimerRef.current = null
                  }
                  hoverTargetRef.current = { id: art.id, rect }
                  return
                }
                hoverTargetRef.current = { id: art.id, rect }
                scheduleHoverDwell(art.id)
              }}
              onHoverEnd={() => {
                hoverTargetRef.current = null
                clearHoverShowTimer()
                if (pinned) return
                hoverHideTimerRef.current = window.setTimeout(
                  () => setInspected(null),
                  180
                )
              }}
              onCardClick={(art, rect, modifiers) => {
                if (modifiers.shiftKey) {
                  selectRangeTo(art.id)
                  return
                }
                if (modifiers.ctrlKey || modifiers.metaKey || batchMode) {
                  toggleSelectOne(art.id)
                  return
                }
                if (art.is_r18 && blurR18 && !revealedIds.has(art.id)) {
                  setRevealedIds((prev) => new Set(prev).add(art.id))
                  return
                }
                if (window.innerWidth <= 900) {
                  setPinned(true)
                  setInspected({ id: art.id, rect })
                  return
                }
                setPinned(false)
                setInspected(null)
                setLightboxOriginRect(rect)
                setLightboxId(art.id)
              }}
              onOpenDetail={(art) => {
                const el = document.querySelector<HTMLElement>(
                  `[data-artwork-id="${art.id}"]`
                )
                setPinned(false)
                setInspected(null)
                setLightboxOriginRect(el?.getBoundingClientRect() ?? null)
                setLightboxId(art.id)
              }}
              onToggleFavorite={(art) => {
                if (!requireAuth()) return
                favoriteMutation.mutate(art.id)
              }}
              onToggleSelect={(art) => toggleSelectOne(art.id)}
              onSelectAll={selectAllArtworks}
              onClearSelection={clearSelection}
              onRevealToggle={(art) => {
                setRevealedIds((prev) => {
                  const next = new Set(prev)
                  if (next.has(art.id)) next.delete(art.id)
                  else next.add(art.id)
                  return next
                })
              }}
              onMoveArtwork={(art, galleryId) => {
                if (!requireAuth()) return
                updateArtworkMutation.mutate({
                  id: art.id,
                  data:
                    galleryId == null
                      ? { clear_gallery: true }
                      : { gallery_id: galleryId },
                })
              }}
              onMoveSelected={(galleryId) => {
                if (!requireAuth()) return
                batchMoveMutation.mutate({
                  ids: [...selectedIds],
                  galleryId,
                })
              }}
              onToggleR18={(art) => {
                if (!requireAuth()) return
                updateArtworkMutation.mutate({
                  id: art.id,
                  data: { is_r18: !art.is_r18 },
                })
              }}
              onDeleteArtwork={(art) => setPendingDeleteArtwork(art)}
              onDeleteSelected={() => setConfirmBatchDeleteOpen(true)}
              onDownloadArtwork={triggerDownload}
              onPinShortcut={(art, rect) => {
                if (pinned && inspected?.id === art.id) {
                  setPinned(false)
                } else {
                  setPinned(true)
                  setInspected({ id: art.id, rect })
                }
              }}
              onReorder={handleReorder}
            />
              )}
          </main>
        </div>
        </div>

        {!isExtensionView ? (
          <>
            <HoverInspector
          artwork={inspectedArtwork}
          anchorRect={inspected?.rect ?? null}
          collection={findCollection(inspectedArtwork?.gallery_id ?? null)}
          pinned={pinned}
          followImage={followPopup}
          onPointerEnter={() => {
            hoverOverPopupRef.current = true
            clearHoverShowTimer()
            if (hoverHideTimerRef.current) {
              window.clearTimeout(hoverHideTimerRef.current)
              hoverHideTimerRef.current = null
            }
          }}
          onPointerLeave={() => {
            hoverOverPopupRef.current = false
            if (!pinned) {
              hoverHideTimerRef.current = window.setTimeout(
                () => setInspected(null),
                180
              )
            }
          }}
          onTogglePin={() => setPinned((prev) => !prev)}
          onClose={() => {
            clearHoverShowTimer()
            hoverTargetRef.current = null
            hoverOverPopupRef.current = false
            setPinned(false)
            setInspected(null)
          }}
          onSelectArtist={handleSelectArtistFromMeta}
          onToggleFavorite={(art) => {
            if (!requireAuth()) return
            favoriteMutation.mutate(art.id)
          }}
          onToggleR18={
            inspectedArtwork?.can_edit
              ? (art) =>
                  updateArtworkMutation.mutate({
                    id: art.id,
                    data: { is_r18: !art.is_r18 },
                  })
              : undefined
          }
          onDelete={
            inspectedArtwork &&
            authUser != null &&
            (inspectedArtwork.owner_id === authUser.id ||
              (authUser.is_admin &&
                inspectedArtwork.effective_visibility === 'public'))
              ? (art) => setPendingDeleteArtwork(art)
              : undefined
          }
          onOpenDetail={(art) => {
            const el = document.querySelector<HTMLElement>(
              `[data-artwork-id="${art.id}"]`
            )
            setPinned(false)
            setInspected(null)
            setLightboxOriginRect(el?.getBoundingClientRect() ?? null)
            setLightboxId(art.id)
          }}
        />

        <ArtworkLightbox
          artwork={lightboxArtwork}
          originRect={lightboxOriginRect}
          index={lightboxIndex}
          total={artworks.length}
          collection={findCollection(lightboxArtwork?.gallery_id ?? null)}
          isBlurred={
            lightboxArtwork != null &&
            lightboxArtwork.is_r18 &&
            blurR18 &&
            !revealedIds.has(lightboxArtwork.id)
          }
          onRevealR18={() => {
            if (lightboxArtwork) {
              setRevealedIds((prev) => new Set(prev).add(lightboxArtwork.id))
            }
          }}
          onClose={() => {
            setLightboxId(null)
            setLightboxOriginRect(null)
          }}
          onStep={(delta) => {
            if (artworks.length === 0 || lightboxIndex < 0) return
            const nextIdx =
              (lightboxIndex + delta + artworks.length) % artworks.length
            const nextArt = artworks[nextIdx]
            if (nextArt) setLightboxId(nextArt.id)
          }}
          onSelectArtist={handleSelectArtistFromMeta}
          onToggleFavorite={(art) => {
            if (!requireAuth()) return
            favoriteMutation.mutate(art.id)
          }}
          onToggleR18={
            lightboxArtwork?.can_edit
              ? (art) =>
                  updateArtworkMutation.mutate({
                    id: art.id,
                    data: { is_r18: !art.is_r18 },
                  })
              : undefined
          }
          onDelete={
            lightboxArtwork &&
            authUser != null &&
            (lightboxArtwork.owner_id === authUser.id ||
              (authUser.is_admin &&
                lightboxArtwork.effective_visibility === 'public'))
              ? (art) => setPendingDeleteArtwork(art)
              : undefined
          }
          onMoveClick={
            lightboxArtwork?.can_edit && myGalleries.length > 0
              ? (art) => {
                  const idx = myGalleries.findIndex((g) => g.id === art.gallery_id)
                  const next = myGalleries[(idx + 1) % myGalleries.length]
                  if (next) {
                    updateArtworkMutation.mutate({
                      id: art.id,
                      data: { gallery_id: next.id },
                    })
                  }
                }
              : undefined
          }
        />
          </>
        ) : null}

        {globalDragActive ? (
          <div className='gal-lb-backdrop pointer-events-none'>
            <div className='grid w-[min(500px,100%)] justify-items-center gap-2 rounded-md border border-dashed border-[var(--gal-accent)] bg-[var(--gal-pop)] px-8 py-11 text-center'>
              <h2 className='text-base font-semibold'>
                {t('Drop files to upload to Community Gallery')}
              </h2>
              {activeCollection?.editable ? (
                <span className='rounded-full border border-[var(--gal-line-strong)] bg-[var(--gal-field)] px-2.5 py-0.5 font-mono text-xs text-[var(--gal-ink)]'>
                  {activeCollection.name}
                </span>
              ) : null}
              <p className='text-xs text-[var(--gal-muted)]'>
                {t(
                  'Supports PNG, JPEG, WebP, GIF, folders, ZIP/TAR archives, or Ctrl+V paste.'
                )}
              </p>
            </div>
          </div>
        ) : null}

        <UploadDialog
          open={uploadOpen}
          onOpenChange={setUploadOpen}
          myGalleries={myGalleries}
          targetGalleryId={uploadTargetGalleryId}
          visibility={uploadVisibility}
          forceR18={uploadForceR18}
          autoCreateGallery={uploadAutoCreate}
          preserveMetadata={uploadPreserveMeta}
          dedup={uploadDedup}
          queue={uploadQueue}
          quota={quotaQuery.data ?? null}
          isUploading={false}
          uploadProgress={null}
          onTargetGalleryChange={setUploadTargetGalleryId}
          onVisibilityChange={setUploadVisibility}
          onToggleForceR18={() => {
            setUploadForceR18((prev) => {
              const next = !prev
              setUploadQueue((q) =>
                q.map((item) =>
                  item.skippedReason ? item : { ...item, isR18: next }
                )
              )
              return next
            })
          }}
          onAutoCreateGalleryChange={setUploadAutoCreate}
          onPreserveMetadataChange={setUploadPreserveMeta}
          onDedupChange={setUploadDedup}
          onToggleItemR18={(itemId) =>
            setUploadQueue((prev) =>
              prev.map((item) =>
                item.id === itemId ? { ...item, isR18: !item.isR18 } : item
              )
            )
          }
          onClearQueue={() => {
            for (const item of uploadQueue) {
              if (item.previewUrl) URL.revokeObjectURL(item.previewUrl)
            }
            setUploadQueue([])
          }}
          onAddEntries={(entries) => void ingestEntries(entries)}
          onConfirmUpload={() => handleConfirmUpload()}
        />

        <UploadQueuePanel
          jobs={uploadJobs}
          liftAboveBatchBar={selectedIds.size > 0}
          paused={queuePaused}
          onSelectGallery={(galleryId) => setActiveScope(String(galleryId))}
          onRemoveJob={(jobId) => {
            cancelledJobIdsRef.current.add(jobId)
            pendingJobsRef.current = pendingJobsRef.current.filter(
              (j) => j.id !== jobId
            )
            setUploadJobs((prev) => prev.filter((j) => j.id !== jobId))
          }}
          onClearFinished={() => {
            setUploadJobs((prev) =>
              prev.filter(
                (j) => j.status === 'queued' || j.status === 'uploading'
              )
            )
          }}
          onResumePaused={() => {
            if (!requireAuth()) return
            void pumpUploadQueue()
          }}
        />

        <GalleryFormDialog
          open={galleryFormOpen}
          onOpenChange={setGalleryFormOpen}
          editing={editingGallery}
          isSubmitting={gallerySaveMutation.isPending}
          onSubmit={(values) => gallerySaveMutation.mutate(values)}
        />

        <BatchActionBar
          selectedCount={selectedIds.size}
          totalCount={artworks.length}
          myGalleries={myGalleries}
          onSelectAll={selectAllArtworks}
          onMove={(galleryId) =>
            batchMoveMutation.mutate({
              ids: [...selectedIds],
              galleryId,
            })
          }
          onDelete={() => setConfirmBatchDeleteOpen(true)}
          onClear={clearSelection}
        />

        <BlockedTagsDialog
          open={blockedTagsOpen}
          onOpenChange={setBlockedTagsOpen}
          tags={blockedTags}
          onSave={(nextTags) => {
            if (!authUser) return
            saveGalleryBlockedTags(authUser.id, nextTags)
            setBlockedTagsState({ userId: authUser.id, tags: nextTags })
            setPinned(false)
            setInspected(null)
            clearSelection()
            toast.success(t('Blocked tags updated'))
          }}
        />

        <GalleryShortcutsDialog
          open={shortcutsOpen}
          onOpenChange={setShortcutsOpen}
        />

        <ConfirmDialog
          open={pendingDeleteGallery != null}
          onOpenChange={(open) => {
            if (!open) setPendingDeleteGallery(null)
          }}
          title={t('Delete gallery')}
          desc={t(
            'Delete "{{name}}"? Its artworks will remain preserved under Uncategorized.',
            { name: pendingDeleteGallery?.name ?? '' }
          )}
          destructive
          isLoading={galleryDeleteMutation.isPending}
          handleConfirm={() => {
            if (pendingDeleteGallery) {
              galleryDeleteMutation.mutate(pendingDeleteGallery.id)
            }
          }}
        />

        <ConfirmDialog
          open={pendingDeleteArtwork != null}
          onOpenChange={(open) => {
            if (!open) setPendingDeleteArtwork(null)
          }}
          title={t('Delete artwork')}
          desc={t('Delete "{{title}}" permanently?', {
            title: pendingDeleteArtwork?.title ?? '',
          })}
          destructive
          isLoading={batchDeleteMutation.isPending}
          handleConfirm={() => {
            if (pendingDeleteArtwork) {
              batchDeleteMutation.mutate([pendingDeleteArtwork.id])
            }
          }}
        />

        <ConfirmDialog
          open={confirmBatchDeleteOpen}
          onOpenChange={setConfirmBatchDeleteOpen}
          title={t('Remove artworks')}
          desc={t('Remove {{count}} selected artworks permanently?', {
            count: selectedIds.size,
          })}
          destructive
          isLoading={batchDeleteMutation.isPending}
          handleConfirm={() =>
            batchDeleteMutation.mutate([...selectedIds])
          }
        />

        <GalleryAuthDialog
          open={authDialogOpen}
          onOpenChange={setAuthDialogOpen}
          discordAvailable={discordAvailable}
          turnstileEnabled={turnstileEnabled}
          turnstileSiteKey={turnstileSiteKey}
          signingIn={signingIn}
          errorMessage={authErrorMessage}
          onStartLogin={(token) => void handleStartDiscordLogin(token)}
        />
      </div>
    </MoyanPublicLayout>
  )
}
