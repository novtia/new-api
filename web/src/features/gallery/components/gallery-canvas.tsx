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
  Check,
  Columns3,
  Eye,
  EyeOff,
  Heart,
  LayoutDashboard,
  Loader2,
  Lock,
  MoreHorizontal,
  Rows3,
} from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Slider } from '@/components/ui/slider'
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

import { fetchGalleryArtwork } from '../api'
import { GALLERY_SORT_OPTIONS } from '../constants'
import {
  computeBentoMasonryLayout,
  computeJustifiedRows,
  resolveColumnCount,
} from '../lib/bento-layout'
import {
  applyArtworkDragData,
  isDragUrlExpiringSoon,
} from '../lib/drag-data'
import { buildArtworkMetaJson, formatAspectRatio } from '../lib/format'
import type { GalleryReadingProgress } from '../lib/reading-progress'
import type {
  GalleryArtwork,
  GalleryArtworksResponse,
  GalleryCollection,
  GalleryLayoutMode,
  GallerySortMode,
} from '../types'
import { GallerySideTools } from './gallery-side-tools'

export interface GalleryCardClickModifiers {
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
}

interface GalleryCanvasProps {
  scopeTitle: string
  scopeIsPrivate: boolean
  pagesByNumber: Record<number, GalleryArtworksResponse>
  artworks: GalleryArtwork[]
  total: number
  pageSize: number
  progressKey: string | null
  restoreTarget: {
    page: number
    artworkId?: number
    scrollY?: number
    nonce: number
  } | null
  isFetchingPages?: boolean
  myGalleries: GalleryCollection[]
  isLoading: boolean
  isError: boolean
  errorMessage?: string
  onEnsurePages: (pages: number[]) => void
  onActivePageChange: (page: number) => void
  onRestoreHandled: (nonce: number) => void
  onReadingProgressChange: (progress: GalleryReadingProgress) => void
  layout: GalleryLayoutMode
  density: number
  sort: GallerySortMode
  blurR18: boolean
  showBadges: boolean
  followPopup: boolean
  batchMode: boolean
  blockedTagCount: number
  revealedIds: Set<number>
  selectedIds: Set<number>
  inspectedId: number | null
  activeFilterTokens: Array<{ key: string; label: string; onRemove: () => void }>
  canManageArtwork: (artwork: GalleryArtwork) => boolean
  onRetry: () => void
  onResetFilters: () => void
  onOpenUpload: () => void
  onLayoutChange: (layout: GalleryLayoutMode) => void
  onDensityChange: (density: number) => void
  onSortChange: (sort: GallerySortMode) => void
  onToggleBlurR18: () => void
  onToggleBadges: () => void
  onToggleFollowPopup: () => void
  onToggleBatchMode: () => void
  onOpenBlockedTags: () => void
  onOpenShortcuts: () => void
  onContextMenuOpen: () => void
  onHoverStart: (artwork: GalleryArtwork, rect: DOMRect) => void
  onHoverEnd: () => void
  onCardClick: (
    artwork: GalleryArtwork,
    rect: DOMRect,
    modifiers: GalleryCardClickModifiers
  ) => void
  onOpenDetail: (artwork: GalleryArtwork) => void
  onToggleFavorite: (artwork: GalleryArtwork) => void
  onToggleSelect: (artwork: GalleryArtwork) => void
  onSelectAll: () => void
  onClearSelection: () => void
  onRevealToggle: (artwork: GalleryArtwork) => void
  onMoveArtwork: (artwork: GalleryArtwork, galleryId: number | null) => void
  onMoveSelected: (galleryId: number | null) => void
  onToggleR18: (artwork: GalleryArtwork) => void
  onDeleteArtwork: (artwork: GalleryArtwork) => void
  onDeleteSelected: () => void
  onDownloadArtwork: (artwork: GalleryArtwork) => void
  onPinShortcut: (artwork: GalleryArtwork, rect: DOMRect) => void
  onReorder: (srcId: number, dstId: number, before: boolean) => void
}

export function GalleryCanvas(props: GalleryCanvasProps) {
  const { t, i18n } = useTranslation()
  const { copyToClipboard } = useCopyToClipboard()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const trackRef = useRef<HTMLDivElement | null>(null)
  const thumbRef = useRef<HTMLDivElement | null>(null)
  const dragStateRef = useRef<{
    startY: number
    startScrollY: number
    maxScroll: number
    maxThumbTop: number
  } | null>(null)
  const [containerWidth, setContainerWidth] = useState(1200)
  const [scrollbarBox, setScrollbarBox] = useState<{
    visible: boolean
    canScrollTop: boolean
    thumbHeight: number
    thumbTop: number
  }>({
    visible: false,
    canScrollTop: false,
    thumbHeight: 0,
    thumbTop: 0,
  })
  const [visiblePage, setVisiblePage] = useState(1)
  const [currentPage, setCurrentPage] = useState(1)
  const handledRestoreNonceRef = useRef<number | null>(null)
  const latestProgressRef = useRef<GalleryReadingProgress | null>(null)
  const saveTimerRef = useRef<number | null>(null)
  const scrollLockRef = useRef<{
    page: number
    targetTop: number
    until: number
  } | null>(null)
  const prevSlotHeightsRef = useRef<number[]>([])
  const onProgressRef = useRef(props.onReadingProgressChange)
  onProgressRef.current = props.onReadingProgressChange
  const onRestoreHandledRef = useRef(props.onRestoreHandled)
  onRestoreHandledRef.current = props.onRestoreHandled
  const onEnsurePagesRef = useRef(props.onEnsurePages)
  onEnsurePagesRef.current = props.onEnsurePages
  const onActivePageChangeRef = useRef(props.onActivePageChange)
  onActivePageChangeRef.current = props.onActivePageChange
  const [draggingId, setDraggingId] = useState<number | null>(null)
  const [dragOver, setDragOver] = useState<{
    id: number
    before: boolean
  } | null>(null)
  const [warmFullIds, setWarmFullIds] = useState<number[]>([])
  const [loadedFullUrls, setLoadedFullUrls] = useState<Set<string>>(
    () => new Set()
  )
  const freshDragUrlsRef = useRef<Map<number, string>>(new Map())
  const inFlightDragRefreshRef = useRef<Set<number>>(new Set())
  const dragRefreshTimerRef = useRef<number | null>(null)
  const mountedRef = useRef(true)

  const promoteWarmFullId = useCallback((id: number) => {
    setWarmFullIds((prev) => {
      if (prev[0] === id) return prev
      return [id, ...prev.filter((item) => item !== id)].slice(0, 8)
    })
  }, [])

  const markFullUrlLoaded = useCallback((url: string) => {
    if (!url) return
    setLoadedFullUrls((prev) => {
      if (prev.has(url)) return prev
      const next = new Set(prev)
      if (next.size >= 64) {
        const oldest = next.values().next().value
        if (oldest !== undefined) next.delete(oldest)
      }
      next.add(url)
      return next
    })
  }, [])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (dragRefreshTimerRef.current != null) {
        window.clearTimeout(dragRefreshTimerRef.current)
        dragRefreshTimerRef.current = null
      }
    }
  }, [])

  const ensureFreshDragUrl = useCallback((art: GalleryArtwork) => {
    const current = freshDragUrlsRef.current.get(art.id) ?? art.drag_url
    if (!isDragUrlExpiringSoon(current, 60)) return
    if (inFlightDragRefreshRef.current.has(art.id)) return
    inFlightDragRefreshRef.current.add(art.id)
    void fetchGalleryArtwork(art.id)
      .then((fresh) => {
        if (mountedRef.current && fresh.drag_url) {
          freshDragUrlsRef.current.set(art.id, fresh.drag_url)
        }
      })
      .catch(() => {
        // Keep the existing drag_url / file_url fallback if refresh fails.
      })
      .finally(() => {
        inFlightDragRefreshRef.current.delete(art.id)
      })
  }, [])

  const totalPages = Math.max(
    1,
    Math.ceil(props.total / Math.max(1, props.pageSize))
  )

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const update = () => {
      const next = el.clientWidth
      if (next > 0) setContainerWidth(next)
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // Compute deterministic per-page layout for every loaded page so slots are
  // completely independent and never shuffle columns across page boundaries.
  const sectionGap = containerWidth < 640 ? 10 : 12
  const pageLayoutCache = useMemo(() => {
    const map = new Map<
      number,
      {
        page: number
        height: number
        masonry: ReturnType<typeof computeBentoMasonryLayout<GalleryArtwork>> | null
        justified: ReturnType<typeof computeJustifiedRows<GalleryArtwork>> | null
      }
    >()
    const orderedPages = Object.values(props.pagesByNumber).sort(
      (a, b) => a.page - b.page
    )
    const seen = new Set<number>()
    for (const page of orderedPages) {
      const uniqueItems: GalleryArtwork[] = []
      for (const item of page.items) {
        if (seen.has(item.id)) continue
        seen.add(item.id)
        uniqueItems.push(item)
      }
      if (props.layout === 'justified') {
        const justified = computeJustifiedRows(
          uniqueItems,
          containerWidth,
          props.density
        )
        let totalH = 0
        for (let i = 0; i < justified.rows.length; i += 1) {
          const row = justified.rows[i]
          if (!row) continue
          let rowH = 0
          for (const entry of row.items) {
            if (entry.height > rowH) rowH = entry.height
          }
          totalH += rowH + (i < justified.rows.length - 1 ? justified.gap : 0)
        }
        map.set(page.page, {
          page: page.page,
          height: Math.max(0, totalH),
          masonry: null,
          justified,
        })
      } else {
        const masonry = computeBentoMasonryLayout(
          uniqueItems,
          containerWidth,
          props.density,
          props.layout
        )
        map.set(page.page, {
          page: page.page,
          height: masonry.containerHeight,
          masonry,
          justified: null,
        })
      }
    }
    return map
  }, [props.pagesByNumber, containerWidth, props.density, props.layout])

  const estimatedPageHeight = useMemo(() => {
    let sum = 0
    let count = 0
    for (const seg of pageLayoutCache.values()) {
      if (seg.height > 200) {
        sum += seg.height
        count += 1
      }
    }
    if (count > 0) return Math.round(sum / count)
    const cols = resolveColumnCount(Math.max(260, containerWidth), props.density)
    return Math.max(800, Math.round((props.pageSize / Math.max(1, cols)) * 260))
  }, [pageLayoutCache, containerWidth, props.density, props.pageSize])

  // Skeleton card pattern painted as a CSS mask on every slot that has no mounted
  // cards, so fast scrollbar drags always show card shapes instead of a blank void.
  const skeletonMask = useMemo(() => {
    const fallbackSizes = [
      [832, 1216],
      [832, 1216],
      [1216, 832],
      [832, 1216],
      [1024, 1024],
      [832, 1216],
    ] as const
    const source =
      props.artworks.length >= 12
        ? props.artworks.slice(0, props.pageSize)
        : Array.from({ length: props.pageSize }, (_, i) => {
            const [w, h] = fallbackSizes[i % fallbackSizes.length] ?? [832, 1216]
            return { id: -(i + 1), width: w, height: h }
          })
    const items = source.map((item, i) => ({
      id: -(i + 1),
      width: item.width,
      height: item.height,
    }))
    const width = Math.max(260, Math.round(containerWidth))
    const rects: string[] = []
    let patternHeight = 0
    if (props.layout === 'justified') {
      const justified = computeJustifiedRows(items, width, props.density)
      for (const row of justified.rows) {
        let x = 0
        let rowH = 0
        for (const entry of row.items) {
          rects.push(
            `<rect x='${x}' y='${patternHeight}' width='${entry.width}' height='${entry.height}' rx='2'/>`
          )
          x += entry.width + justified.gap
          rowH = Math.max(rowH, entry.height)
        }
        patternHeight += rowH + justified.gap
      }
    } else {
      const masonry = computeBentoMasonryLayout(
        items,
        width,
        props.density,
        props.layout
      )
      for (const entry of masonry.placed) {
        rects.push(
          `<rect x='${entry.left}' y='${entry.top}' width='${entry.width}' height='${entry.height}' rx='2'/>`
        )
      }
      patternHeight = masonry.containerHeight + masonry.gap
    }
    patternHeight = Math.max(1, Math.round(patternHeight))
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${width}' height='${patternHeight}' fill='white'>${rects.join('')}</svg>`
    const url = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
    return {
      maskImage: url,
      WebkitMaskImage: url,
      maskSize: `${width}px ${patternHeight}px`,
      WebkitMaskSize: `${width}px ${patternHeight}px`,
      maskRepeat: 'repeat-y',
      WebkitMaskRepeat: 'repeat-y',
    } satisfies React.CSSProperties
  }, [props.artworks, props.pageSize, props.layout, props.density, containerWidth])

  const slotLayout = useMemo(() => {
    const heights: number[] = []
    const tops: number[] = []
    let cursor = 0
    for (let p = 1; p <= totalPages; p += 1) {
      const seg = pageLayoutCache.get(p)
      const h = seg ? seg.height : estimatedPageHeight
      tops.push(cursor)
      heights.push(h)
      cursor += h + (p < totalPages ? sectionGap : 0)
    }
    return { heights, tops, totalHeight: cursor }
  }, [totalPages, pageLayoutCache, estimatedPageHeight, sectionGap])

  // Compensate scrollY before paint if a page slot above the viewport resolves
  // with a slightly different actual height than the estimate.
  useLayoutEffect(() => {
    const prev = prevSlotHeightsRef.current
    prevSlotHeightsRef.current = slotLayout.heights
    if (
      prev.length !== slotLayout.heights.length ||
      dragStateRef.current ||
      scrollLockRef.current ||
      props.restoreTarget != null
    ) {
      return
    }
    let delta = 0
    const stopIdx = Math.min(visiblePage - 1, slotLayout.heights.length)
    for (let i = 0; i < stopIdx; i += 1) {
      const nextH = slotLayout.heights[i] ?? 0
      const prevH = prev[i] ?? 0
      delta += nextH - prevH
    }
    if (Math.abs(delta) > 1) {
      window.scrollBy(0, delta)
    }
  }, [slotLayout.heights, visiblePage, props.restoreTarget])

  const flushReadingProgress = useCallback(() => {
    if (saveTimerRef.current != null) {
      window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
    }
    if (latestProgressRef.current) {
      onProgressRef.current(latestProgressRef.current)
    }
  }, [])

  useEffect(() => {
    const onUnload = () => flushReadingProgress()
    window.addEventListener('pagehide', onUnload)
    window.addEventListener('beforeunload', onUnload)
    return () => {
      window.removeEventListener('pagehide', onUnload)
      window.removeEventListener('beforeunload', onUnload)
      flushReadingProgress()
    }
  }, [flushReadingProgress])

  // Restore saved reading progress (or reset to top) once per scope load.
  useLayoutEffect(() => {
    const target = props.restoreTarget
    if (!target || props.isLoading || props.isError) return
    if (handledRestoreNonceRef.current === target.nonce) return
    handledRestoreNonceRef.current = target.nonce
    const clampedPage = Math.min(Math.max(1, target.page), totalPages)
    setVisiblePage(clampedPage)
    setCurrentPage(clampedPage)
    onActivePageChangeRef.current(clampedPage)
    scrollLockRef.current = null

    const el = containerRef.current
    const maxScroll = Math.max(
      0,
      document.documentElement.scrollHeight - window.innerHeight
    )
    let top = 0
    if (target.artworkId != null && el) {
      const card = el.querySelector<HTMLElement>(
        `[data-artwork-id="${target.artworkId}"]`
      )
      if (card) {
        top = Math.max(0, card.getBoundingClientRect().top + window.scrollY - 96)
      }
    }
    if (top === 0 && target.scrollY != null && target.scrollY > 0) {
      top = target.scrollY
    } else if (top === 0 && clampedPage > 1 && el) {
      const gridTop = el.getBoundingClientRect().top + window.scrollY
      const slotTop = slotLayout.tops[clampedPage - 1] ?? 0
      top = Math.max(0, gridTop + slotTop - 88)
    }
    window.scrollTo({ top: Math.min(maxScroll, top) })
    onRestoreHandledRef.current(target.nonce)
  }, [
    props.restoreTarget,
    props.isLoading,
    props.isError,
    totalPages,
    slotLayout.tops,
  ])

  // Real 60fps document scroll sync: updates custom scrollbar, active virtual page,
  // triggers on-demand page fetches for visible slots, and saves reading progress.
  useEffect(() => {
    const updateScrollState = () => {
      const el = containerRef.current
      const doc = document.documentElement
      const maxScroll = doc.scrollHeight - window.innerHeight
      const canScrollTop = window.scrollY > 40
      if (!el || window.innerWidth < 768 || maxScroll <= 4) {
        setScrollbarBox((prev) =>
          prev.visible || prev.canScrollTop !== canScrollTop
            ? { ...prev, visible: false, canScrollTop }
            : prev
        )
      } else {
        const trackH =
          trackRef.current && trackRef.current.getBoundingClientRect().height > 0
            ? trackRef.current.getBoundingClientRect().height
            : Math.max(80, window.innerHeight - 108)
        const thumbH = Math.max(
          36,
          Math.round(trackH * (window.innerHeight / doc.scrollHeight))
        )
        const maxThumbTop = Math.max(0, trackH - thumbH)
        const ratio = Math.min(1, Math.max(0, window.scrollY / maxScroll))
        setScrollbarBox({
          visible: true,
          canScrollTop,
          thumbHeight: thumbH,
          thumbTop: Math.round(ratio * maxThumbTop),
        })
      }

      if (!el || props.isLoading || props.total <= 0) {
        return
      }

      const lock = scrollLockRef.current
      if (lock) {
        const arrived =
          (lock.targetTop > 0 || lock.page === 1) &&
          Math.abs(window.scrollY - lock.targetTop) <= 12
        if (arrived || Date.now() >= lock.until) {
          scrollLockRef.current = null
        } else {
          setVisiblePage((prev) => (prev === lock.page ? prev : lock.page))
          setCurrentPage((prev) => (prev === lock.page ? prev : lock.page))
          return
        }
      }

      const gridRect = el.getBoundingClientRect()
      const gridTop = gridRect.top + window.scrollY
      const viewportTopInGrid = Math.max(0, window.scrollY - gridTop)
      const refY = viewportTopInGrid + 120

      let nextPage = 1
      for (let i = 0; i < slotLayout.tops.length; i += 1) {
        const slotTop = slotLayout.tops[i] ?? 0
        if (refY >= slotTop) {
          nextPage = i + 1
        } else {
          break
        }
      }
      nextPage = Math.min(totalPages, Math.max(1, nextPage))

      setVisiblePage((prev) => (prev === nextPage ? prev : nextPage))
      onActivePageChangeRef.current(nextPage)

      // Determine which pages should be fetched for the current viewport position.
      const toEnsure: number[] = [nextPage]
      const slotTop = slotLayout.tops[nextPage - 1] ?? 0
      const slotHeight = slotLayout.heights[nextPage - 1] ?? estimatedPageHeight
      const posInSlot = Math.max(0, viewportTopInGrid - slotTop)
      if (nextPage > 1 && posInSlot <= slotHeight * 0.35) {
        toEnsure.push(nextPage - 1)
      }
      if (
        nextPage < totalPages &&
        (posInSlot + window.innerHeight >= slotHeight * (2 / 3) ||
          (gridRect.height > 0 &&
            window.innerHeight - gridRect.top >= gridRect.height * (2 / 3)))
      ) {
        toEnsure.push(nextPage + 1)
      }
      onEnsurePagesRef.current(toEnsure)

      setCurrentPage((prev) => (prev === nextPage ? prev : nextPage))
      if (props.progressKey && !props.restoreTarget) {
        let anchorArtId = props.pagesByNumber[nextPage]?.items[0]?.id
        const activeSection = el.querySelector<HTMLElement>(
          `[data-gallery-page="${nextPage}"]`
        )
        if (activeSection) {
          const cards =
            activeSection.querySelectorAll<HTMLElement>('[data-artwork-id]')
          for (const card of cards) {
            const rect = card.getBoundingClientRect()
            if (rect.bottom >= 24) {
              const parsedId = Number.parseInt(
                card.getAttribute('data-artwork-id') ?? '',
                10
              )
              if (Number.isFinite(parsedId)) {
                anchorArtId = parsedId
                break
              }
            }
          }
        }
        latestProgressRef.current = {
          page: nextPage,
          artworkId: anchorArtId,
          scrollY: window.scrollY,
          updatedAt: Date.now(),
        }
        if (saveTimerRef.current != null) {
          window.clearTimeout(saveTimerRef.current)
        }
        saveTimerRef.current = window.setTimeout(() => {
          saveTimerRef.current = null
          if (latestProgressRef.current) {
            onProgressRef.current(latestProgressRef.current)
          }
        }, 250)
      }
    }
    updateScrollState()
    let rafId = 0
    const schedule = () => {
      if (rafId) return
      rafId = window.requestAnimationFrame(() => {
        rafId = 0
        updateScrollState()
      })
    }
    const ro = new ResizeObserver(schedule)
    if (containerRef.current) ro.observe(containerRef.current)
    ro.observe(document.documentElement)
    const cancelScrollLock = () => {
      scrollLockRef.current = null
    }
    window.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule, { passive: true })
    window.addEventListener('wheel', cancelScrollLock, { passive: true })
    window.addEventListener('touchstart', cancelScrollLock, { passive: true })
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId)
      ro.disconnect()
      window.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      window.removeEventListener('wheel', cancelScrollLock)
      window.removeEventListener('touchstart', cancelScrollLock)
    }
  }, [
    props.isLoading,
    props.total,
    props.pagesByNumber,
    props.progressKey,
    props.restoreTarget,
    totalPages,
    slotLayout.tops,
    slotLayout.heights,
    estimatedPageHeight,
  ])

  const handleJumpToPage = (targetPage: number) => {
    const clamped = Math.min(Math.max(1, targetPage), totalPages)
    const windowPages: number[] = []
    if (clamped > 1) windowPages.push(clamped - 1)
    windowPages.push(clamped)
    if (clamped < totalPages) windowPages.push(clamped + 1)
    onEnsurePagesRef.current(windowPages)

    const el = containerRef.current
    const maxScroll = Math.max(
      0,
      document.documentElement.scrollHeight - window.innerHeight
    )
    let top = 0
    if (clamped > 1 && el) {
      const gridTop = el.getBoundingClientRect().top + window.scrollY
      const slotTop = slotLayout.tops[clamped - 1] ?? 0
      top = Math.min(maxScroll, Math.max(0, gridTop + slotTop - 88))
    }
    const distance = Math.abs(top - window.scrollY)
    const lockMs = Math.min(2500, Math.max(900, Math.round(distance / 8)))
    scrollLockRef.current = {
      page: clamped,
      targetTop: top,
      until: Date.now() + lockMs,
    }
    setVisiblePage(clamped)
    setCurrentPage(clamped)
    onActivePageChangeRef.current(clamped)
    window.scrollTo({ top, behavior: 'smooth' })
    if (props.progressKey) {
      const progress: GalleryReadingProgress = {
        page: clamped,
        artworkId: props.pagesByNumber[clamped]?.items[0]?.id,
        scrollY: top,
        updatedAt: Date.now(),
      }
      latestProgressRef.current = progress
      onProgressRef.current(progress)
    }
  }

  const renderCard = (
    art: GalleryArtwork,
    width: number,
    height: number,
    stylePos?: { left: number; top: number }
  ) => {
    const isBlurred =
      art.is_r18 && props.blurR18 && !props.revealedIds.has(art.id)
    const isInspected = props.inspectedId === art.id
    const isSelected = props.selectedIds.has(art.id)
    const isOverBefore = dragOver?.id === art.id && dragOver.before
    const isOverAfter = dragOver?.id === art.id && !dragOver.before
    const canManage = props.canManageArtwork(art)
    const showMultiMenu = props.selectedIds.size > 1 && isSelected
    const hasDeletableSelected = props.artworks.some(
      (item) => props.selectedIds.has(item.id) && props.canManageArtwork(item)
    )
    const showCheckIndicator = props.batchMode || isSelected
    const gridThumbUrl = `${art.thumb_url}${art.thumb_url.includes('?') ? '&' : '?'}s=grid`
    const shouldMountFull =
      warmFullIds.includes(art.id) || draggingId === art.id
    const isFullReady =
      !isBlurred && shouldMountFull && loadedFullUrls.has(art.file_url)
    const canDragThumbFallback =
      !isBlurred && !art.has_metadata && !isFullReady
    const useArticleDrag =
      isBlurred || (!isFullReady && !canDragThumbFallback)

    return (
      <ContextMenu
        key={art.id}
        onOpenChange={(open) => {
          if (open) props.onContextMenuOpen()
        }}
      >
        <ContextMenuTrigger
          render={
            <article
              data-artwork-id={art.id}
              tabIndex={0}
              draggable={useArticleDrag}
              aria-label={art.is_r18 ? `${art.title} (R18)` : art.title}
              aria-selected={props.batchMode ? isSelected : undefined}
              style={{
                width,
                height,
                ...(stylePos ? { left: stylePos.left, top: stylePos.top } : {}),
              }}
              onPointerEnter={(event) => {
                if (event.pointerType === 'touch') return
                if (dragRefreshTimerRef.current != null) {
                  window.clearTimeout(dragRefreshTimerRef.current)
                }
                dragRefreshTimerRef.current = window.setTimeout(() => {
                  dragRefreshTimerRef.current = null
                  if (!isBlurred) {
                    ensureFreshDragUrl(art)
                  }
                  promoteWarmFullId(art.id)
                }, 15)
                props.onHoverStart(
                  art,
                  event.currentTarget.getBoundingClientRect()
                )
              }}
              onPointerLeave={(event) => {
                if (event.pointerType === 'touch') return
                if (dragRefreshTimerRef.current != null) {
                  window.clearTimeout(dragRefreshTimerRef.current)
                  dragRefreshTimerRef.current = null
                }
                props.onHoverEnd()
              }}
              onPointerDown={(event) => {
                if (event.pointerType === 'touch') return
                if (!isBlurred) {
                  ensureFreshDragUrl(art)
                }
                promoteWarmFullId(art.id)
              }}
              onClick={(event) => {
                props.onCardClick(
                  art,
                  event.currentTarget.getBoundingClientRect(),
                  {
                    ctrlKey: event.ctrlKey,
                    metaKey: event.metaKey,
                    shiftKey: event.shiftKey,
                  }
                )
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  props.onCardClick(
                    art,
                    event.currentTarget.getBoundingClientRect(),
                    {
                      ctrlKey: event.ctrlKey,
                      metaKey: event.metaKey,
                      shiftKey: event.shiftKey,
                    }
                  )
                } else if (event.key === 'p' || event.key === 'P') {
                  event.preventDefault()
                  props.onPinShortcut(
                    art,
                    event.currentTarget.getBoundingClientRect()
                  )
                }
              }}
              onDragStart={(event) => {
                setDraggingId(art.id)
                event.dataTransfer.setData(
                  'application/x-nai-card-id',
                  String(art.id)
                )
                if (isBlurred) {
                  event.dataTransfer.effectAllowed = 'move'
                  return
                }
                applyArtworkDragData(
                  event.dataTransfer,
                  art,
                  freshDragUrlsRef.current.get(art.id),
                  'copyMove'
                )
              }}
              onDragEnd={() => {
                setDraggingId(null)
                setDragOver(null)
              }}
              onDragOver={(event) => {
                if (draggingId == null || draggingId === art.id) return
                event.preventDefault()
                const rect = event.currentTarget.getBoundingClientRect()
                const before = event.clientX - rect.left < rect.width / 2
                setDragOver({ id: art.id, before })
              }}
              onDragLeave={() => {
                if (dragOver?.id === art.id) setDragOver(null)
              }}
              onDrop={(event) => {
                if (draggingId == null || draggingId === art.id) return
                event.preventDefault()
                event.stopPropagation()
                const rect = event.currentTarget.getBoundingClientRect()
                const before = event.clientX - rect.left < rect.width / 2
                setDragOver(null)
                props.onReorder(draggingId, art.id, before)
              }}
              className={cn(
                'group',
                stylePos
                  ? 'gal-art-card'
                  : 'relative shrink-0 cursor-pointer overflow-hidden rounded-[2px] bg-[var(--gal-field)] select-none hover:z-10 hover:ring-1 hover:ring-[var(--gal-card-ring)]',
                isInspected && 'is-inspected',
                isSelected && 'is-selected',
                draggingId === art.id && 'opacity-30',
                isOverBefore && 'drag-over-before',
                isOverAfter && 'drag-over-after'
              )}
            />
          }
        >
          <img
            src={gridThumbUrl}
            srcSet={`${gridThumbUrl} 360w, ${art.thumb_url} 720w`}
            sizes={`${Math.max(1, Math.round(width))}px`}
            alt={art.title}
            draggable={canDragThumbFallback}
            loading='lazy'
            decoding='async'
            className={cn(
              'block size-full object-cover transition-transform duration-300',
              isBlurred
                ? 'pointer-events-none scale-110 blur-[22px] saturate-[0.86]'
                : 'group-hover:scale-[1.012]'
            )}
          />

          {shouldMountFull ? (
            <img
              ref={(node) => {
                if (
                  node &&
                  node.complete &&
                  node.naturalWidth > 0 &&
                  !loadedFullUrls.has(art.file_url)
                ) {
                  markFullUrlLoaded(art.file_url)
                }
              }}
              src={art.file_url}
              alt=''
              aria-hidden='true'
              draggable={isFullReady}
              data-gallery-full-drag='true'
              onLoad={() => markFullUrlLoaded(art.file_url)}
              className={cn(
                'absolute inset-0 block size-full object-cover transition-transform duration-300',
                isFullReady
                  ? 'opacity-100 group-hover:scale-[1.012]'
                  : 'pointer-events-none opacity-0'
              )}
            />
          ) : null}

          {isBlurred ? (
            <div className='pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1 bg-black/20 text-white/95'>
              <strong className='rounded-[2px] bg-black/60 px-2 py-0.5 font-mono text-[11px] tracking-[0.14em] backdrop-blur-sm'>
                R18
              </strong>
              <span className='text-[10.5px] text-white/75 opacity-0 transition-opacity group-hover:opacity-100'>
                {t('Click to reveal')}
              </span>
            </div>
          ) : null}

          {showCheckIndicator ? (
            <button
              type='button'
              aria-label={isSelected ? t('Deselect') : t('Select')}
              onClick={(event) => {
                event.stopPropagation()
                props.onToggleSelect(art)
              }}
              className={cn(
                'absolute top-2 left-2 z-10 grid size-5 place-items-center rounded-full border backdrop-blur-sm transition-colors',
                isSelected
                  ? 'border-[var(--gal-accent)] bg-[var(--gal-accent)] text-[var(--gal-accent-ink)]'
                  : 'border-white/70 bg-black/40 text-transparent hover:border-white'
              )}
            >
              <Check className='size-3' strokeWidth={2.5} />
            </button>
          ) : null}

          {art.effective_visibility === 'private' && !showCheckIndicator ? (
            <span
              aria-label={t('Private')}
              className='pointer-events-none absolute top-2 left-2 grid size-5 place-items-center rounded-full bg-black/50 text-white/85 backdrop-blur-sm'
            >
              <Lock className='size-2.5' />
            </span>
          ) : null}

          <button
            type='button'
            aria-label={art.liked ? t('Remove favorite') : t('Favorite')}
            onClick={(event) => {
              event.stopPropagation()
              props.onToggleFavorite(art)
            }}
            className={cn(
              'absolute top-2 right-2 grid size-[26px] place-items-center rounded-full bg-black/55 text-white/90 opacity-0 backdrop-blur-sm transition-opacity group-hover:opacity-100',
              art.liked && 'text-[#e56b78] opacity-100'
            )}
          >
            <Heart
              className='size-3'
              fill={art.liked ? 'currentColor' : 'none'}
            />
          </button>

          {props.showBadges ? (
            <div className='pointer-events-none absolute inset-x-0 bottom-0 flex justify-between bg-gradient-to-t from-black/75 to-transparent px-2 pt-5 pb-1.5 font-mono text-[10.5px] text-white/90'>
              <span>
                {art.is_r18 ? (
                  <b className='text-[var(--gal-r18)]'>R18 · </b>
                ) : null}
                {formatAspectRatio(art.width, art.height)}
              </span>
              <span>
                {art.width}×{art.height}
              </span>
            </div>
          ) : null}
        </ContextMenuTrigger>

        <ContextMenuContent className='z-[210] w-52'>
          {showMultiMenu ? (
            <>
              <ContextMenuGroup>
                <ContextMenuLabel>
                  {t('{{count}} selected', {
                    count: formatNumber(props.selectedIds.size, locale),
                  })}
                </ContextMenuLabel>
              </ContextMenuGroup>
              <ContextMenuSeparator />
              {props.myGalleries.length > 0 ? (
                <ContextMenuSub>
                  <ContextMenuSubTrigger>
                    {t('Move to gallery')}
                  </ContextMenuSubTrigger>
                  <ContextMenuSubContent className='z-[211] w-44'>
                    <ContextMenuItem onClick={() => props.onMoveSelected(null)}>
                      {t('Uncategorized')}
                    </ContextMenuItem>
                    {props.myGalleries.map((gal) => (
                      <ContextMenuItem
                        key={gal.id}
                        onClick={() => props.onMoveSelected(gal.id)}
                      >
                        <span className='truncate'>{gal.name}</span>
                      </ContextMenuItem>
                    ))}
                  </ContextMenuSubContent>
                </ContextMenuSub>
              ) : null}
              <ContextMenuItem onClick={props.onSelectAll}>
                {t('Select all')}
                <ContextMenuShortcut>Ctrl+A</ContextMenuShortcut>
              </ContextMenuItem>
              <ContextMenuItem onClick={props.onClearSelection}>
                {t('Clear selection')}
                <ContextMenuShortcut>Esc</ContextMenuShortcut>
              </ContextMenuItem>
              {hasDeletableSelected ? (
                <>
                  <ContextMenuSeparator />
                  <ContextMenuItem
                    variant='destructive'
                    onClick={props.onDeleteSelected}
                  >
                    {t('Remove')}
                    <ContextMenuShortcut>Del</ContextMenuShortcut>
                  </ContextMenuItem>
                </>
              ) : null}
            </>
          ) : (
            <>
              <ContextMenuItem onClick={() => props.onOpenDetail(art)}>
                {t('View full')}
                <ContextMenuShortcut>Enter</ContextMenuShortcut>
              </ContextMenuItem>
              <ContextMenuItem
                onClick={(event) => {
                  const cardEl = document.querySelector<HTMLElement>(
                    `[data-artwork-id="${art.id}"]`
                  )
                  const fallbackRect =
                    event.currentTarget.getBoundingClientRect()
                  props.onPinShortcut(
                    art,
                    cardEl?.getBoundingClientRect() ?? fallbackRect
                  )
                }}
              >
                {t('Pin popup')}
                <ContextMenuShortcut>P</ContextMenuShortcut>
              </ContextMenuItem>
              <ContextMenuItem onClick={() => props.onToggleSelect(art)}>
                {isSelected ? t('Deselect') : t('Select')}
              </ContextMenuItem>
              <ContextMenuItem onClick={() => props.onToggleFavorite(art)}>
                {art.liked ? t('Remove favorite') : t('Favorite')}
                <ContextMenuShortcut>F</ContextMenuShortcut>
              </ContextMenuItem>
              {art.is_r18 && props.blurR18 ? (
                <ContextMenuItem onClick={() => props.onRevealToggle(art)}>
                  {isBlurred ? t('Reveal image') : t('Blur R18')}
                </ContextMenuItem>
              ) : null}
              <ContextMenuSeparator />
              {art.prompt ? (
                <ContextMenuItem
                  onClick={() => void copyToClipboard(art.prompt)}
                >
                  {t('Copy prompt')}
                  <ContextMenuShortcut>C</ContextMenuShortcut>
                </ContextMenuItem>
              ) : null}
              <ContextMenuItem
                onClick={() => void copyToClipboard(buildArtworkMetaJson(art))}
              >
                {t('Copy JSON')}
              </ContextMenuItem>
              {art.seed ? (
                <ContextMenuItem
                  onClick={() => void copyToClipboard(art.seed)}
                >
                  {t('Copy seed')}
                </ContextMenuItem>
              ) : null}
              <ContextMenuItem onClick={() => props.onDownloadArtwork(art)}>
                {t('Download original')}
                <ContextMenuShortcut>D</ContextMenuShortcut>
              </ContextMenuItem>
              {canManage ? (
                <>
                  <ContextMenuSeparator />
                  {props.myGalleries.length > 0 ? (
                    <ContextMenuSub>
                      <ContextMenuSubTrigger>
                        {t('Move to gallery')}
                      </ContextMenuSubTrigger>
                      <ContextMenuSubContent className='z-[211] w-44'>
                        <ContextMenuItem
                          onClick={() => props.onMoveArtwork(art, null)}
                        >
                          {t('Uncategorized')}
                        </ContextMenuItem>
                        {props.myGalleries.map((gal) => (
                          <ContextMenuItem
                            key={gal.id}
                            onClick={() => props.onMoveArtwork(art, gal.id)}
                          >
                            <span className='truncate'>{gal.name}</span>
                          </ContextMenuItem>
                        ))}
                      </ContextMenuSubContent>
                    </ContextMenuSub>
                  ) : null}
                  <ContextMenuItem onClick={() => props.onToggleR18(art)}>
                    {art.is_r18 ? t('Mark as all ages') : t('Mark as R18')}
                    <ContextMenuShortcut>R</ContextMenuShortcut>
                  </ContextMenuItem>
                  <ContextMenuItem
                    variant='destructive'
                    onClick={() => props.onDeleteArtwork(art)}
                  >
                    {t('Delete')}
                    <ContextMenuShortcut>Del</ContextMenuShortcut>
                  </ContextMenuItem>
                </>
              ) : null}
            </>
          )}
        </ContextMenuContent>
      </ContextMenu>
    )
  }

  let bodyContent: React.ReactNode
  if (props.isLoading) {
    bodyContent = <LoadingState message={t('Loading gallery...')} />
  } else if (props.isError) {
    bodyContent = (
      <ErrorState
        description={props.errorMessage}
        onRetry={props.onRetry}
      />
    )
  } else if (props.artworks.length === 0) {
    bodyContent = (
      <EmptyState
        title={t('No matching artworks')}
        description={t(
          'Clear active filters or drag images, folders, ZIP archives, or paste from clipboard to upload.'
        )}
        action={
          <div className='flex gap-2'>
            <Button variant='outline' size='sm' onClick={props.onResetFilters}>
              {t('Clear filters')}
            </Button>
            <Button size='sm' onClick={props.onOpenUpload}>
              {t('Upload artwork')}
            </Button>
          </div>
        }
      />
    )
  } else if (props.total > 0) {
    const renderStart = Math.max(1, visiblePage - 2)
    const renderEnd = Math.min(totalPages, visiblePage + 2)
    bodyContent = (
      <div className='flex w-full flex-col' style={{ gap: sectionGap }}>
        {Array.from({ length: totalPages }, (_, index) => {
          const pageNum = index + 1
          const slotHeight = slotLayout.heights[index] ?? estimatedPageHeight
          const inRenderWindow = pageNum >= renderStart && pageNum <= renderEnd
          const seg = inRenderWindow ? pageLayoutCache.get(pageNum) : undefined

          const justified = seg?.justified
          if (justified) {
            return (
              <div
                key={pageNum}
                data-gallery-page={pageNum}
                className='flex w-full flex-col'
                style={{ gap: justified.gap }}
              >
                {justified.rows.map((row) => (
                  <div
                    key={row.items[0]?.item.id ?? 'empty'}
                    className='flex w-full'
                    style={{ gap: justified.gap }}
                  >
                    {row.items.map((entry) =>
                      renderCard(entry.item, entry.width, entry.height)
                    )}
                  </div>
                ))}
              </div>
            )
          }
          if (seg?.masonry) {
            return (
              <div
                key={pageNum}
                data-gallery-page={pageNum}
                className='relative w-full'
                style={{ height: seg.masonry.containerHeight }}
              >
                {seg.masonry.placed.map((entry) =>
                  renderCard(entry.item, entry.width, entry.height, {
                    left: entry.left,
                    top: entry.top,
                  })
                )}
              </div>
            )
          }
          return (
            <div
              key={pageNum}
              data-gallery-page={pageNum}
              aria-hidden='true'
              className='w-full bg-[var(--gal-field)]'
              style={{ height: slotHeight, ...skeletonMask }}
            />
          )
        })}
      </div>
    )
  }

  return (
    <div className='flex flex-col'>
      <div className='mb-4 flex flex-wrap items-end justify-between gap-4'>
        <div className='flex min-w-0 flex-wrap items-baseline gap-3'>
          <h1 className='text-[19px] leading-tight font-semibold tracking-tight text-[var(--gal-ink)]'>
            {props.scopeTitle}
          </h1>
          <span className='font-mono text-xs text-[var(--gal-muted)]'>
            {t('{{count}} items', { count: formatNumber(props.total, locale) })}
            {props.scopeIsPrivate ? ` · ${t('Private')}` : ''}
          </span>
          {props.activeFilterTokens.length > 0 ? (
            <div className='flex flex-wrap items-center gap-2.5'>
              {props.activeFilterTokens.map((tok) => (
                <span
                  key={tok.key}
                  className='inline-flex items-center gap-1 border-b border-[var(--gal-accent-dim)] pb-0.5 text-[11.5px] text-[var(--gal-accent)]'
                >
                  {tok.label}
                  <button
                    type='button'
                    onClick={tok.onRemove}
                    className='text-[var(--gal-muted)] hover:text-[var(--gal-ink)]'
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          ) : null}
        </div>

        <div className='flex flex-wrap items-center gap-2.5 text-xs text-[var(--gal-muted)]'>
          <div
            role='group'
            aria-label={t('Layout mode')}
            className='inline-flex items-center gap-0.5 rounded-lg border border-[var(--gal-line)] bg-[var(--gal-pop)]/70 p-0.5'
          >
            {(
              [
                { value: 'smart', label: t('Bento'), icon: LayoutDashboard },
                { value: 'justified', label: t('Justified'), icon: Rows3 },
                { value: 'masonry', label: t('Masonry'), icon: Columns3 },
              ] as const
            ).map((opt) => {
              const Icon = opt.icon
              const active = props.layout === opt.value
              return (
                <Button
                  key={opt.value}
                  type='button'
                  variant='ghost'
                  size='icon'
                  aria-label={opt.label}
                  title={opt.label}
                  aria-pressed={active}
                  onClick={() => props.onLayoutChange(opt.value)}
                  className={cn(
                    'size-7 rounded-md text-[var(--gal-muted)] hover:bg-[var(--gal-hover)] hover:text-[var(--gal-ink)]',
                    active &&
                      'bg-[var(--gal-active)] text-[var(--gal-ink)] hover:bg-[var(--gal-active)]'
                  )}
                >
                  <Icon className='size-3.5' />
                </Button>
              )
            })}
          </div>

          <Button
            type='button'
            variant='ghost'
            size='icon'
            aria-label={t('Blur R18')}
            title={t('Blur R18')}
            aria-pressed={props.blurR18}
            onClick={props.onToggleBlurR18}
            className={cn(
              'size-8 rounded-lg border border-[var(--gal-line)] bg-[var(--gal-pop)]/70 text-[var(--gal-muted)] hover:bg-[var(--gal-hover)] hover:text-[var(--gal-ink)]',
              props.blurR18 &&
                'border-[var(--gal-r18)]/40 bg-[var(--gal-r18-soft)] text-[var(--gal-r18)] hover:bg-[var(--gal-r18-soft)] hover:text-[var(--gal-r18)]'
            )}
          >
            {props.blurR18 ? (
              <EyeOff className='size-3.5' />
            ) : (
              <Eye className='size-3.5' />
            )}
          </Button>

          <span className='h-3.5 w-px bg-[var(--gal-line-strong)]' aria-hidden='true' />

          <Select
            value={props.sort}
            onValueChange={(val) => {
              if (val) props.onSortChange(val as GallerySortMode)
            }}
          >
            <SelectTrigger className='h-7 w-auto min-w-[116px] border-0 bg-transparent px-1 text-xs text-[var(--gal-ink-2)] shadow-none focus-visible:ring-0'>
              <SelectValue>
                {t(
                  GALLERY_SORT_OPTIONS.find((opt) => opt.value === props.sort)
                    ?.labelKey ?? props.sort
                )}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {GALLERY_SORT_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {t(opt.labelKey)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <div className='w-16 max-sm:hidden' title={t('Column density')}>
            <Slider
              min={3}
              max={6}
              step={1}
              value={[props.density]}
              onValueChange={(vals) => {
                const next = Array.isArray(vals) ? vals[0] : vals
                if (typeof next === 'number') props.onDensityChange(next)
              }}
            />
          </div>

          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  type='button'
                  variant='ghost'
                  size='icon'
                  className='size-7 text-[var(--gal-muted)] hover:bg-[var(--gal-hover)] hover:text-[var(--gal-ink)]'
                  aria-label={t('More display options')}
                />
              }
            >
              <MoreHorizontal className='size-4' />
            </DropdownMenuTrigger>
            <DropdownMenuContent align='end' className='w-48'>
              <DropdownMenuItem onClick={props.onToggleBadges}>
                <span className='flex-1'>{t('Always show resolution')}</span>
                <span
                  className={cn(
                    'size-1.5 rounded-full bg-[var(--gal-line-strong)]',
                    props.showBadges && 'bg-[var(--gal-accent)]'
                  )}
                />
              </DropdownMenuItem>
              <DropdownMenuItem onClick={props.onToggleFollowPopup}>
                <span className='flex-1'>{t('Attach popup to image')}</span>
                <span
                  className={cn(
                    'size-1.5 rounded-full bg-[var(--gal-line-strong)]',
                    props.followPopup && 'bg-[var(--gal-accent)]'
                  )}
                />
              </DropdownMenuItem>
              <DropdownMenuItem onClick={props.onToggleBatchMode}>
                <span className='flex-1'>{t('Batch select')}</span>
                <span
                  className={cn(
                    'size-1.5 rounded-full bg-[var(--gal-line-strong)]',
                    props.batchMode && 'bg-[var(--gal-accent)]'
                  )}
                />
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={props.onOpenBlockedTags}>
                <span className='flex-1'>{t('Blocked tags')}</span>
                {props.blockedTagCount > 0 ? (
                  <span className='font-mono text-[11px] text-muted-foreground'>
                    {formatNumber(props.blockedTagCount, locale)}
                  </span>
                ) : null}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={props.onOpenShortcuts}>
                <span className='flex-1'>{t('Keyboard shortcuts')}</span>
                <span className='font-mono text-[11px] text-muted-foreground'>
                  ?
                </span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <div className='flex w-full items-start'>
        <div className='flex min-w-0 flex-1 flex-col'>
          <div ref={containerRef} className='w-full'>
            {bodyContent}
          </div>

          {props.isFetchingPages ? (
            <div
              role='status'
              aria-live='polite'
              className='flex items-center justify-center gap-2 py-8 text-xs text-[var(--gal-muted)]'
            >
              <Loader2 className='size-3.5 animate-spin' aria-hidden='true' />
              <span>{t('Loading more artworks...')}</span>
            </div>
          ) : null}

          {!props.isLoading &&
          !props.isError &&
          props.total > 0 &&
          Boolean(props.pagesByNumber[totalPages]) ? (
            <div className='py-8 text-center font-mono text-[11px] text-[var(--gal-muted)]'>
              {t('All {{count}} artworks loaded', {
                count: formatNumber(props.total || props.artworks.length, locale),
              })}
            </div>
          ) : null}
        </div>

        <GallerySideTools
          visible={!props.isLoading && !props.isError && props.total > 0}
          scrollbarVisible={scrollbarBox.visible}
          thumbHeight={scrollbarBox.thumbHeight}
          thumbTop={scrollbarBox.thumbTop}
          canScrollTop={scrollbarBox.canScrollTop || currentPage > 1}
          currentPage={currentPage}
          totalPages={totalPages}
          isJumping={props.isFetchingPages}
          trackRef={trackRef}
          thumbRef={thumbRef}
          onTrackPointerDown={(event) => {
            if (event.target === thumbRef.current) return
            const track = trackRef.current
            if (!track) return
            const rect = track.getBoundingClientRect()
            const maxScroll = Math.max(
              0,
              document.documentElement.scrollHeight - window.innerHeight
            )
            const clickRatio = Math.min(
              1,
              Math.max(
                0,
                (event.clientY - rect.top) / Math.max(1, rect.height)
              )
            )
            window.scrollTo({ top: clickRatio * maxScroll })
          }}
          onThumbPointerDown={(event) => {
            event.preventDefault()
            event.stopPropagation()
            const track = trackRef.current
            if (!track) return
            const trackH = track.getBoundingClientRect().height
            const maxThumbTop = Math.max(1, trackH - scrollbarBox.thumbHeight)
            const maxScroll = Math.max(
              0,
              document.documentElement.scrollHeight - window.innerHeight
            )
            dragStateRef.current = {
              startY: event.clientY,
              startScrollY: window.scrollY,
              maxScroll,
              maxThumbTop,
            }
            event.currentTarget.setPointerCapture(event.pointerId)
          }}
          onThumbPointerMove={(event) => {
            const drag = dragStateRef.current
            if (!drag) return
            const dy = event.clientY - drag.startY
            const nextScrollY = Math.min(
              drag.maxScroll,
              Math.max(
                0,
                drag.startScrollY + (dy / drag.maxThumbTop) * drag.maxScroll
              )
            )
            window.scrollTo({ top: nextScrollY })
          }}
          onThumbPointerUp={(event) => {
            if (!dragStateRef.current) return
            dragStateRef.current = null
            if (event.currentTarget.hasPointerCapture(event.pointerId)) {
              event.currentTarget.releasePointerCapture(event.pointerId)
            }
          }}
          onThumbPointerCancel={() => {
            dragStateRef.current = null
          }}
          onBackToTop={() => handleJumpToPage(1)}
          onJumpToPage={handleJumpToPage}
        />
      </div>
    </div>
  )
}
