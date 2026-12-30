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

import { ChevronLeft, ChevronRight, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard'
import { cn } from '@/lib/utils'

import { fetchGalleryArtwork } from '../api'
import { applyArtworkDragData } from '../lib/drag-data'
import { buildArtworkMetaJson } from '../lib/format'
import type { GalleryArtwork, GalleryCollection } from '../types'
import { ArtworkAuthorHeader, MetadataSpecBody } from './metadata-spec-sheet'

const OPEN_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'
const CLOSE_EASE = 'cubic-bezier(0.4, 0, 0.2, 1)'
const DRAG_URL_REFRESH_MS = 4 * 60 * 1000

function fitLightboxMediaBox(
  naturalW: number,
  naturalH: number,
  backdrop: HTMLDivElement,
  panel: HTMLElement
): { width: number; height: number } | null {
  if (
    naturalW <= 0 ||
    naturalH <= 0 ||
    backdrop.clientWidth <= 0 ||
    backdrop.clientHeight <= 0
  ) {
    return null
  }
  const bpStyle = window.getComputedStyle(backdrop)
  const padX =
    (Number.parseFloat(bpStyle.paddingLeft) || 0) +
    (Number.parseFloat(bpStyle.paddingRight) || 0)
  const padY =
    (Number.parseFloat(bpStyle.paddingTop) || 0) +
    (Number.parseFloat(bpStyle.paddingBottom) || 0)
  const shell = backdrop.firstElementChild as HTMLElement | null
  const shellStyle = shell ? window.getComputedStyle(shell) : null
  const gap = shellStyle
    ? Number.parseFloat(shellStyle.columnGap || shellStyle.gap) || 20
    : 20
  const isNarrow = window.innerWidth <= 900
  const panelW = isNarrow ? 0 : panel.getBoundingClientRect().width
  const availW = Math.max(120, backdrop.clientWidth - padX - panelW - gap - 2)
  const availH = Math.max(
    120,
    isNarrow
      ? Math.round(window.innerHeight * 0.5)
      : backdrop.clientHeight - padY - 2
  )
  const scale = Math.min(1, availW / naturalW, availH / naturalH)
  return {
    width: Math.max(1, Math.round(naturalW * scale)),
    height: Math.max(1, Math.round(naturalH * scale)),
  }
}

interface ArtworkLightboxProps {
  artwork: GalleryArtwork | null
  originRect?: DOMRect | null
  index: number
  total: number
  collection: GalleryCollection | null
  isBlurred: boolean
  onRevealR18: () => void
  onClose: () => void
  onStep: (delta: -1 | 1) => void
  onSelectArtist: (artist: string) => void
  onToggleFavorite: (artwork: GalleryArtwork) => void
  onToggleR18?: (artwork: GalleryArtwork) => void
  onDelete?: (artwork: GalleryArtwork) => void
  onMoveClick?: (artwork: GalleryArtwork) => void
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

export function ArtworkLightbox(props: ArtworkLightboxProps) {
  const { t } = useTranslation()
  const { copyToClipboard } = useCopyToClipboard()
  const art = props.artwork
  const artId = art?.id ?? null

  const backdropRef = useRef<HTMLDivElement | null>(null)
  const mediaRef = useRef<HTMLDivElement | null>(null)
  const panelRef = useRef<HTMLElement | null>(null)
  const hasPlayedOpenRef = useRef(false)
  const closingRef = useRef(false)
  const closeTimerRef = useRef<number | null>(null)
  const [loadedSrc, setLoadedSrc] = useState<string>('')
  const [refreshedDrag, setRefreshedDrag] = useState<{
    id: number
    url: string
  } | null>(null)

  const fullLoaded = art != null && loadedSrc === art.file_url
  const canDragOriginal = art != null && !props.isBlurred && fullLoaded
  const canDragPendingUrl = art != null && !props.isBlurred && !fullLoaded
  const activeDragUrl =
    (refreshedDrag?.id === artId ? refreshedDrag.url : art?.drag_url) ||
    art?.file_url ||
    ''
  const artWidth = art?.width ?? 0
  const artHeight = art?.height ?? 0
  const isOpen = artId != null

  // Refresh the short-lived signed drag_url on open and periodically while the
  // lightbox stays open so dragging into other web apps never hits an expired signature.
  useEffect(() => {
    if (artId == null) return
    let cancelled = false
    const refresh = () => {
      void fetchGalleryArtwork(artId)
        .then((fresh) => {
          if (cancelled || !fresh.drag_url) return
          setRefreshedDrag({ id: artId, url: fresh.drag_url })
        })
        .catch(() => {
          // Keep using the drag_url already present on the artwork item.
        })
    }
    refresh()
    const timer = window.setInterval(refresh, DRAG_URL_REFRESH_MS)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [artId])

  // Lock background page scroll while the lightbox is open (and keep it locked
  // continuously when stepping between artworks) without disturbing scrollY.
  useLayoutEffect(() => {
    if (!isOpen) return
    const html = document.documentElement
    const body = document.body
    const prevHtmlOverflow = html.style.overflow
    const prevBodyOverflow = body.style.overflow
    const prevBodyOverscroll = body.style.overscrollBehavior
    const prevBodyPaddingRight = body.style.paddingRight
    const scrollbarWidth = window.innerWidth - html.clientWidth
    html.style.overflow = 'hidden'
    body.style.overflow = 'hidden'
    body.style.overscrollBehavior = 'none'
    if (scrollbarWidth > 0) {
      body.style.paddingRight = `${scrollbarWidth}px`
    }
    return () => {
      html.style.overflow = prevHtmlOverflow
      body.style.overflow = prevBodyOverflow
      body.style.overscrollBehavior = prevBodyOverscroll
      body.style.paddingRight = prevBodyPaddingRight
    }
  }, [isOpen])

  useEffect(() => {
    return () => {
      if (closeTimerRef.current != null) {
        window.clearTimeout(closeTimerRef.current)
      }
    }
  }, [])

  // Keep lightbox frame locked to the artwork's aspect ratio on viewport resize
  // so cold-loaded images never collapse to 0x0 or cause layout jumps.
  useEffect(() => {
    if (artId == null || artWidth <= 0 || artHeight <= 0) return
    const syncSize = () => {
      const backdrop = backdropRef.current
      const media = mediaRef.current
      const panel = panelRef.current
      if (!backdrop || !media || !panel) return
      const box = fitLightboxMediaBox(artWidth, artHeight, backdrop, panel)
      if (!box) return
      media.style.width = `${box.width}px`
      media.style.height = `${box.height}px`
      media.classList.add('is-sized')
    }
    window.addEventListener('resize', syncSize)
    return () => window.removeEventListener('resize', syncSize)
  }, [artId, artWidth, artHeight])

  // Reset per-session animation state whenever lightbox unmounts (art becomes null).
  useEffect(() => {
    if (artId == null) {
      hasPlayedOpenRef.current = false
      closingRef.current = false
      if (closeTimerRef.current != null) {
        window.clearTimeout(closeTimerRef.current)
        closeTimerRef.current = null
      }
    }
  }, [artId])

  // FLIP hero entrance from the clicked card rect on initial open, and crisp
  // subtle cross-scale when stepping between artworks inside the open lightbox.
  useLayoutEffect(() => {
    if (artId == null) return
    const backdrop = backdropRef.current
    const media = mediaRef.current
    const panel = panelRef.current
    if (!backdrop || !media || !panel) return

    // Lock the media box to its final fitted dimensions before measuring so
    // cold-cache images (0x0 before decode) never inflate the FLIP scale > 1.
    const fitted = fitLightboxMediaBox(artWidth, artHeight, backdrop, panel)
    if (fitted) {
      media.style.width = `${fitted.width}px`
      media.style.height = `${fitted.height}px`
      media.classList.add('is-sized')
    } else {
      media.style.width = ''
      media.style.height = ''
      media.classList.remove('is-sized')
    }

    if (prefersReducedMotion()) return

    if (hasPlayedOpenRef.current) {
      media.style.transition = 'none'
      media.style.transform = 'scale(0.98)'
      media.style.opacity = '0.72'
      const raf = window.requestAnimationFrame(() => {
        void media.offsetWidth
        media.style.transition = `transform 190ms ${OPEN_EASE}, opacity 170ms ${OPEN_EASE}`
        media.style.transform = 'scale(1)'
        media.style.opacity = '1'
      })
      return () => window.cancelAnimationFrame(raf)
    }

    hasPlayedOpenRef.current = true
    const target = media.getBoundingClientRect()
    const origin =
      props.originRect ??
      document
        .querySelector<HTMLElement>(`[data-artwork-id="${artId}"]`)
        ?.getBoundingClientRect() ??
      null

    backdrop.style.transition = 'none'
    backdrop.style.opacity = '0'
    panel.style.transition = 'none'
    panel.style.opacity = '0'
    panel.style.transform = 'translate3d(28px, 0, 0) scale(0.975)'

    const sxRaw =
      origin != null && target.width > 0 ? origin.width / target.width : 0
    const syRaw =
      origin != null && target.height > 0 ? origin.height / target.height : 0
    const canFlip =
      origin != null &&
      origin.width > 0 &&
      origin.height > 0 &&
      target.width > 0 &&
      target.height > 0 &&
      sxRaw > 0 &&
      syRaw > 0 &&
      sxRaw <= 1.25 &&
      syRaw <= 1.25

    if (canFlip) {
      const dx = origin.left + origin.width / 2 - (target.left + target.width / 2)
      const dy = origin.top + origin.height / 2 - (target.top + target.height / 2)
      media.style.transition = 'none'
      media.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${sxRaw}, ${syRaw})`
      media.style.borderRadius = '3px'
      media.style.opacity = '1'
    } else {
      media.style.transition = 'none'
      media.style.transform = 'scale(0.93)'
      media.style.opacity = '0'
    }

    const raf = window.requestAnimationFrame(() => {
      void media.offsetWidth
      backdrop.style.transition = `opacity 280ms ${OPEN_EASE}`
      backdrop.style.opacity = '1'

      media.style.transition = canFlip
        ? `transform 360ms ${OPEN_EASE}, border-radius 360ms ${OPEN_EASE}`
        : `transform 280ms ${OPEN_EASE}, opacity 240ms ${OPEN_EASE}`
      media.style.transform = 'translate3d(0, 0, 0) scale(1, 1)'
      media.style.borderRadius = '8px'
      media.style.opacity = '1'

      panel.style.transition = `opacity 260ms ${OPEN_EASE} 55ms, transform 340ms ${OPEN_EASE} 55ms`
      panel.style.opacity = '1'
      panel.style.transform = 'translate3d(0, 0, 0) scale(1)'
    })
    return () => window.cancelAnimationFrame(raf)
  }, [artId, artWidth, artHeight, props.originRect])

  const requestClose = useCallback(() => {
    if (closingRef.current) return
    const currentId = artId
    const backdrop = backdropRef.current
    const media = mediaRef.current
    const panel = panelRef.current
    if (currentId == null || !backdrop || !media || !panel || prefersReducedMotion()) {
      props.onClose()
      return
    }

    const target = media.getBoundingClientRect()
    const dest = document
      .querySelector<HTMLElement>(`[data-artwork-id="${currentId}"]`)
      ?.getBoundingClientRect()
    const canFlipBack =
      dest != null &&
      dest.width > 0 &&
      dest.height > 0 &&
      target.width > 0 &&
      target.height > 0 &&
      dest.bottom > 0 &&
      dest.top < window.innerHeight

    if (!canFlipBack && (target.width === 0 || target.height === 0)) {
      props.onClose()
      return
    }

    closingRef.current = true
    backdrop.style.transition = `opacity 230ms ${CLOSE_EASE}`
    backdrop.style.opacity = '0'

    panel.style.transition = `opacity 160ms ${CLOSE_EASE}, transform 200ms ${CLOSE_EASE}`
    panel.style.opacity = '0'
    panel.style.transform = 'translate3d(20px, 0, 0) scale(0.98)'

    if (canFlipBack) {
      const dx = dest.left + dest.width / 2 - (target.left + target.width / 2)
      const dy = dest.top + dest.height / 2 - (target.top + target.height / 2)
      const sx = dest.width / target.width
      const sy = dest.height / target.height
      media.style.transition = `transform 240ms ${CLOSE_EASE}, border-radius 240ms ${CLOSE_EASE}, opacity 240ms ${CLOSE_EASE}`
      media.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${sx}, ${sy})`
      media.style.borderRadius = '3px'
      media.style.opacity = '0.92'
    } else {
      media.style.transition = `transform 200ms ${CLOSE_EASE}, opacity 180ms ${CLOSE_EASE}`
      media.style.transform = 'scale(0.94)'
      media.style.opacity = '0'
    }

    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null
      closingRef.current = false
      props.onClose()
    }, 240)
  }, [artId, props])

  useEffect(() => {
    if (!art) return
    const onKey = (event: KeyboardEvent) => {
      const target = document.activeElement as HTMLElement | null
      const inField =
        target != null &&
        (/INPUT|TEXTAREA|SELECT/.test(target.tagName) || target.isContentEditable)
      if (event.key === 'Escape') {
        requestClose()
        return
      }
      if (closingRef.current) return
      if (inField) return
      if (event.key === 'ArrowLeft') {
        props.onStep(-1)
        return
      }
      if (event.key === 'ArrowRight') {
        props.onStep(1)
        return
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return
      const lower = event.key.toLowerCase()
      if (lower === 'f') {
        event.preventDefault()
        props.onToggleFavorite(art)
      } else if (lower === 'c' && art.prompt) {
        const sel = window.getSelection()?.toString() ?? ''
        if (!sel) {
          event.preventDefault()
          void copyToClipboard(art.prompt)
        }
      } else if (lower === 'd') {
        event.preventDefault()
        const a = document.createElement('a')
        a.href = art.download_url
        a.download = art.original_filename
        document.body.appendChild(a)
        a.click()
        a.remove()
      } else if (lower === 'r' && props.onToggleR18) {
        event.preventDefault()
        props.onToggleR18(art)
      } else if (
        (event.key === 'Delete' || event.key === 'Backspace') &&
        props.onDelete
      ) {
        event.preventDefault()
        props.onDelete(art)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [art, props, copyToClipboard, requestClose])

  if (!art) return null

  return (
    <div
      ref={backdropRef}
      role='dialog'
      aria-modal='true'
      aria-label={t('Artwork preview')}
      className='gal-lb-backdrop'
      onClick={(event) => {
        if (event.target === event.currentTarget) requestClose()
      }}
    >
      <div
        className='gal-lb-shell'
        onClick={(event) => {
          if (event.target === event.currentTarget) requestClose()
        }}
      >
        <div
          className='relative flex min-h-0 min-w-0 flex-initial items-center justify-center'
          onClick={(event) => {
            if (event.target === event.currentTarget) requestClose()
          }}
        >
          <div
            ref={mediaRef}
            draggable={canDragPendingUrl}
            onDragStart={(event) => {
              if (event.target !== event.currentTarget) return
              if (!canDragPendingUrl || !art) {
                event.preventDefault()
                return
              }
              applyArtworkDragData(
                event.dataTransfer,
                art,
                activeDragUrl,
                'copy'
              )
            }}
            className={cn(
              'gal-lb-media group select-none',
              canDragPendingUrl && 'cursor-grab active:cursor-grabbing'
            )}
          >
            {art.thumb_url && !fullLoaded ? (
              <img
                src={art.thumb_url}
                alt=''
                aria-hidden='true'
                draggable={false}
                className={cn(
                  'pointer-events-none size-full object-contain select-none transition-[filter] duration-200',
                  props.isBlurred && 'scale-[1.06] blur-[28px] saturate-[0.85]'
                )}
              />
            ) : null}
            <img
              src={art.file_url}
              alt={art.title}
              draggable={canDragOriginal}
              onLoad={() => setLoadedSrc(art.file_url)}
              onDragStart={(event) => {
                if (!canDragOriginal) {
                  event.preventDefault()
                  return
                }
                applyArtworkDragData(
                  event.dataTransfer,
                  art,
                  activeDragUrl,
                  'copy'
                )
              }}
              className={cn(
                'size-full object-contain select-none transition-[filter,opacity] duration-200',
                !fullLoaded && art.thumb_url && 'absolute inset-0 opacity-0',
                props.isBlurred && 'scale-[1.06] blur-[28px] saturate-[0.85]',
                canDragOriginal && 'cursor-grab active:cursor-grabbing'
              )}
            />

            {props.isBlurred ? (
              <button
                type='button'
                onClick={props.onRevealR18}
                className='absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 rounded border border-white/20 bg-black/75 px-3.5 py-1.5 text-xs whitespace-nowrap text-white backdrop-blur-md transition-colors hover:border-[var(--gal-r18)] hover:text-[var(--gal-r18)]'
              >
                {t('R18 blurred · Click to reveal')}
              </button>
            ) : null}

            {props.total > 1 ? (
              <>
                <button
                  type='button'
                  aria-label={t('Previous')}
                  onClick={() => props.onStep(-1)}
                  className='absolute top-1/2 left-3 grid size-[34px] -translate-y-1/2 place-items-center rounded-full border border-white/15 bg-black/50 text-white/85 opacity-0 backdrop-blur-md transition-opacity group-hover:opacity-100 hover:bg-black/75 max-md:opacity-90'
                >
                  <ChevronLeft className='size-4' />
                </button>
                <button
                  type='button'
                  aria-label={t('Next')}
                  onClick={() => props.onStep(1)}
                  className='absolute top-1/2 right-3 grid size-[34px] -translate-y-1/2 place-items-center rounded-full border border-white/15 bg-black/50 text-white/85 opacity-0 backdrop-blur-md transition-opacity group-hover:opacity-100 hover:bg-black/75 max-md:opacity-90'
                >
                  <ChevronRight className='size-4' />
                </button>
              </>
            ) : null}

            <div className='pointer-events-none absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-2.5 rounded-full border border-white/10 bg-black/55 px-2.5 py-1 font-mono text-[10.5px] whitespace-nowrap text-white/85 opacity-80 backdrop-blur-md transition-opacity group-hover:opacity-100'>
              <span>
                {props.index + 1} / {Math.max(1, props.total)}
              </span>
              <span className='opacity-35'>·</span>
              <span>
                {art.width} × {art.height}
              </span>
            </div>
          </div>
        </div>

        <aside
          ref={panelRef}
          aria-label={t('Artwork parameters')}
          className='gal-lb-panel'
        >
          <ArtworkAuthorHeader
            artwork={art}
            actions={
              <>
                {props.onMoveClick ? (
                  <Button
                    type='button'
                    variant='ghost'
                    size='sm'
                    className='h-7 px-2 text-xs text-[var(--gal-muted)] hover:bg-[var(--gal-hover)] hover:text-[var(--gal-ink)]'
                    onClick={() => props.onMoveClick?.(art)}
                  >
                    {t('Move')}
                  </Button>
                ) : null}
                <Button
                  type='button'
                  variant='ghost'
                  size='icon'
                  className='size-7 text-[var(--gal-muted)] hover:bg-[var(--gal-hover)] hover:text-[var(--gal-ink)]'
                  aria-label={t('Close')}
                  title={`${t('Close')} (Esc)`}
                  onClick={requestClose}
                >
                  <X className='size-3.5' />
                </Button>
              </>
            }
          />

          <div className='min-h-0 flex-initial overflow-y-auto overscroll-contain px-4 py-3'>
            <MetadataSpecBody
              artwork={art}
              collection={props.collection}
              onSelectArtist={props.onSelectArtist}
              onToggleR18={
                props.onToggleR18 ? () => props.onToggleR18?.(art) : undefined
              }
              promptMaxHeightClassName='max-h-[184px]'
              undesiredMaxHeightClassName='max-h-[92px]'
            />
          </div>

          <div className='flex items-center justify-between border-t border-[var(--gal-line)] px-4 py-2.5 text-[11.5px]'>
            <div className='flex items-center gap-3.5'>
              {art.prompt ? (
                <button
                  type='button'
                  className='text-[var(--gal-ink-2)] hover:text-[var(--gal-ink)]'
                  onClick={() => void copyToClipboard(art.prompt)}
                >
                  {t('Copy prompt')}
                </button>
              ) : null}
              <button
                type='button'
                className='text-[var(--gal-ink-2)] hover:text-[var(--gal-ink)]'
                onClick={() => void copyToClipboard(buildArtworkMetaJson(art))}
              >
                JSON
              </button>
              <button
                type='button'
                className={cn(
                  'hover:text-[var(--gal-ink)]',
                  art.liked ? 'text-[var(--gal-r18)]' : 'text-[var(--gal-ink-2)]'
                )}
                onClick={() => props.onToggleFavorite(art)}
              >
                {art.liked ? t('Favorited') : t('Favorite')}
              </button>
              {props.onDelete ? (
                <button
                  type='button'
                  className='text-[var(--gal-r18)] hover:underline hover:underline-offset-2'
                  onClick={() => props.onDelete?.(art)}
                >
                  {t('Delete')}
                </button>
              ) : null}
            </div>
            <a
              href={art.download_url}
              download={art.original_filename}
              className='font-medium text-[var(--gal-accent)] hover:underline hover:underline-offset-2'
            >
              {t('Download original')}
            </a>
          </div>
        </aside>
      </div>
    </div>
  )
}
