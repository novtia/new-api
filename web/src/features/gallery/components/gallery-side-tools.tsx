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

import { ArrowUpToLine, ChevronDown, ChevronUp, Loader2 } from 'lucide-react'
import {
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'

interface GallerySideToolsProps {
  visible: boolean
  scrollbarVisible: boolean
  thumbHeight: number
  thumbTop: number
  canScrollTop: boolean
  currentPage: number
  totalPages: number
  isJumping?: boolean
  trackRef: RefObject<HTMLDivElement | null>
  thumbRef: RefObject<HTMLDivElement | null>
  onTrackPointerDown: (event: React.PointerEvent<HTMLDivElement>) => void
  onThumbPointerDown: (event: React.PointerEvent<HTMLDivElement>) => void
  onThumbPointerMove: (event: React.PointerEvent<HTMLDivElement>) => void
  onThumbPointerUp: (event: React.PointerEvent<HTMLDivElement>) => void
  onThumbPointerCancel: () => void
  onBackToTop: () => void
  onJumpToPage: (page: number) => void
}

const DOCK_GAP_PX = 10
const DOCK_WIDTH_PX = 48
const DOCK_VIEWPORT_MARGIN_PX = 8

export function GallerySideTools(props: GallerySideToolsProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const railRef = useRef<HTMLDivElement | null>(null)
  const [dockLeft, setDockLeft] = useState<number | null>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(String(props.currentPage))

  useEffect(() => {
    if (!editing) {
      setDraft(String(props.currentPage))
    }
  }, [props.currentPage, editing])

  useLayoutEffect(() => {
    if (!props.visible) return
    const updatePosition = () => {
      const el = railRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      const maxLeft = Math.max(
        DOCK_VIEWPORT_MARGIN_PX,
        window.innerWidth - DOCK_WIDTH_PX - DOCK_VIEWPORT_MARGIN_PX
      )
      const nextLeft = Math.max(
        DOCK_VIEWPORT_MARGIN_PX,
        Math.min(Math.round(rect.right + DOCK_GAP_PX), maxLeft)
      )
      setDockLeft((prev) => (prev === nextLeft ? prev : nextLeft))
    }
    updatePosition()
    const ro = new ResizeObserver(updatePosition)
    if (railRef.current) ro.observe(railRef.current)
    if (railRef.current?.parentElement) {
      ro.observe(railRef.current.parentElement)
    }
    ro.observe(document.documentElement)
    window.addEventListener('resize', updatePosition, { passive: true })
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', updatePosition)
    }
  }, [props.visible])

  if (!props.visible) {
    return (
      <div className='ml-2 hidden w-2.5 shrink-0 md:flex' aria-hidden='true' />
    )
  }

  const commitPage = () => {
    setEditing(false)
    const parsed = Number.parseInt(draft.trim(), 10)
    if (!Number.isFinite(parsed)) {
      setDraft(String(props.currentPage))
      return
    }
    const clamped = Math.min(Math.max(1, parsed), Math.max(1, props.totalPages))
    setDraft(String(clamped))
    if (clamped !== props.currentPage) {
      props.onJumpToPage(clamped)
    }
  }

  const safeTotalPages = Math.max(1, props.totalPages)

  return (
    <>
      <div
        ref={railRef}
        className='ml-2 hidden w-2.5 shrink-0 flex-col items-center md:sticky md:top-[84px] md:flex md:h-[calc(100svh-108px)]'
      >
        {props.scrollbarVisible ? (
          <div
            ref={props.trackRef}
            aria-hidden='true'
            className='gal-side-scrollbar h-full w-2.5 cursor-pointer'
            onPointerDown={props.onTrackPointerDown}
          >
            <div
              ref={props.thumbRef}
              className='gal-side-scrollbar-thumb w-full cursor-grab rounded-full active:cursor-grabbing'
              style={{
                height: props.thumbHeight,
                transform: `translate3d(0, ${props.thumbTop}px, 0)`,
              }}
              onPointerDown={props.onThumbPointerDown}
              onPointerMove={props.onThumbPointerMove}
              onPointerUp={props.onThumbPointerUp}
              onPointerCancel={props.onThumbPointerCancel}
            />
          </div>
        ) : null}
      </div>

      {dockLeft != null ? (
        <aside
          aria-label={t('Gallery navigation tools')}
          aria-busy={props.isJumping || undefined}
          style={{ left: dockLeft }}
          className='gal-side-dock hidden md:flex'
        >
          <div className='gal-side-dock-item'>
            <Input
              type='text'
              inputMode='numeric'
              pattern='[0-9]*'
              value={draft}
              aria-label={t('Page number')}
              title={t('Jump to page')}
              className='h-[18px] w-full rounded border-transparent bg-transparent px-0 text-center font-mono text-[12px] font-medium text-[var(--gal-ink)] tabular-nums shadow-none transition-colors hover:bg-[var(--gal-dock-hover)] focus-visible:border-[var(--gal-accent-dim)] focus-visible:bg-[var(--gal-pop)] focus-visible:ring-0'
              onFocus={(event) => {
                setEditing(true)
                event.currentTarget.select()
              }}
              onChange={(event) => {
                const cleaned = event.target.value.replaceAll(/\D/g, '')
                setDraft(cleaned)
              }}
              onBlur={commitPage}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  event.currentTarget.blur()
                } else if (event.key === 'Escape') {
                  event.preventDefault()
                  setEditing(false)
                  setDraft(String(props.currentPage))
                  event.currentTarget.blur()
                }
              }}
            />
            <span className='inline-flex items-center justify-center gap-0.5 font-mono text-[9.5px] leading-none text-[var(--gal-dock-ink)] tabular-nums'>
              {props.isJumping ? (
                <Loader2 className='size-2.5 animate-spin' aria-hidden='true' />
              ) : (
                '/'
              )}{' '}
              {formatNumber(safeTotalPages, locale)}
            </span>
          </div>

          <div className='gal-side-dock-divider' aria-hidden='true' />

          <Button
            type='button'
            variant='ghost'
            disabled={props.currentPage <= 1}
            aria-label={t('Previous page')}
            title={t('Previous page')}
            className='gal-side-dock-item'
            onClick={() =>
              props.onJumpToPage(Math.max(1, props.currentPage - 1))
            }
          >
            <ChevronUp
              className='size-[15px]'
              strokeWidth={1.7}
              aria-hidden='true'
            />
            <span className='text-center whitespace-normal'>
              {t('Previous page')}
            </span>
          </Button>

          <div className='gal-side-dock-divider' aria-hidden='true' />

          <Button
            type='button'
            variant='ghost'
            disabled={props.currentPage >= safeTotalPages}
            aria-label={t('Next page')}
            title={t('Next page')}
            className='gal-side-dock-item'
            onClick={() =>
              props.onJumpToPage(
                Math.min(safeTotalPages, props.currentPage + 1)
              )
            }
          >
            <ChevronDown
              className='size-[15px]'
              strokeWidth={1.7}
              aria-hidden='true'
            />
            <span className='text-center whitespace-normal'>
              {t('Next page')}
            </span>
          </Button>

          <div className='gal-side-dock-divider' aria-hidden='true' />

          <Button
            type='button'
            variant='ghost'
            disabled={!props.canScrollTop}
            aria-label={t('Back to top')}
            title={t('Back to top')}
            className='gal-side-dock-item'
            onClick={props.onBackToTop}
          >
            <ArrowUpToLine
              className='size-[15px]'
              strokeWidth={1.7}
              aria-hidden='true'
            />
            <span className='text-center whitespace-normal'>{t('Top')}</span>
          </Button>
        </aside>
      ) : null}
    </>
  )
}
