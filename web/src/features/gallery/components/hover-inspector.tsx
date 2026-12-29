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

import { Pin, X } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard'
import { cn } from '@/lib/utils'

import { buildArtworkMetaJson } from '../lib/format'
import type { GalleryArtwork, GalleryCollection } from '../types'
import { ArtworkAuthorHeader, MetadataSpecBody } from './metadata-spec-sheet'

interface HoverInspectorProps {
  artwork: GalleryArtwork | null
  anchorRect: DOMRect | null
  collection: GalleryCollection | null
  pinned: boolean
  followImage: boolean
  onPointerEnter: () => void
  onPointerLeave: () => void
  onTogglePin: () => void
  onClose: () => void
  onSelectArtist: (artist: string) => void
  onToggleFavorite: (artwork: GalleryArtwork) => void
  onToggleR18?: (artwork: GalleryArtwork) => void
  onDelete?: (artwork: GalleryArtwork) => void
  onOpenDetail: (artwork: GalleryArtwork) => void
}

export function HoverInspector(props: HoverInspectorProps) {
  const { t } = useTranslation()
  const { copyToClipboard } = useCopyToClipboard()
  const ref = useRef<HTMLElement | null>(null)
  const [pos, setPos] = useState<{
    left: number
    top: number
    width: number
    arrowTop: number
    side: 'right' | 'left'
    docked: boolean
  }>({ left: 0, top: 64, width: 320, arrowTop: 44, side: 'right', docked: false })

  useLayoutEffect(() => {
    if (!props.artwork) return
    const isNarrow = window.innerWidth <= 900
    if (!props.followImage || !props.anchorRect || isNarrow) {
      setPos({
        left: 0,
        top: 64,
        width: Math.min(440, Math.max(280, Math.round(window.innerWidth * 0.28))),
        arrowTop: 44,
        side: 'right',
        docked: true,
      })
      return
    }
    const r = props.anchorRect
    const gap = 12
    const margin = 12
    const topMin = 62
    const spaceRight = Math.max(0, window.innerWidth - r.right - gap - margin)
    const spaceLeft = Math.max(0, r.left - gap - margin)
    const minComfort = 240
    const idealMax = Math.min(440, Math.max(300, Math.round(window.innerWidth * 0.28)))
    const placeLeft = spaceRight < minComfort && spaceLeft > spaceRight
    const avail = placeLeft ? spaceLeft : spaceRight
    const width = Math.max(
      Math.min(minComfort, avail),
      Math.min(idealMax, avail)
    )
    const left = placeLeft
      ? Math.max(margin, r.left - width - gap)
      : Math.min(window.innerWidth - width - margin, r.right + gap)
    const renderedH = ref.current?.offsetHeight || 460
    const cappedH = Math.min(renderedH, window.innerHeight - topMin - margin)
    const top = Math.max(
      topMin,
      Math.min(window.innerHeight - cappedH - margin, r.top)
    )
    const midY = r.top + Math.min(r.height, 240) * 0.5
    const arrowTop = Math.max(24, Math.min(cappedH - 24, midY - top))
    setPos({
      left: Math.round(left),
      top: Math.round(top),
      width: Math.round(width),
      arrowTop: Math.round(arrowTop),
      side: placeLeft ? 'left' : 'right',
      docked: false,
    })
  }, [props.artwork, props.anchorRect, props.followImage])

  if (!props.artwork) return null
  const art = props.artwork

  const inlineStyle: React.CSSProperties = pos.docked
    ? {
        top: 64,
        right: 18,
        left: 'auto',
        width: pos.width,
      }
    : ({
        top: pos.top,
        left: pos.left,
        width: pos.width,
        '--gal-arrow-top': `${pos.arrowTop}px`,
      } as React.CSSProperties)

  return (
    <aside
      ref={ref}
      role='complementary'
      aria-label={t('Image metadata')}
      onPointerEnter={props.onPointerEnter}
      onPointerLeave={props.onPointerLeave}
      style={inlineStyle}
      className={cn(
        'gal-inspector flex flex-col max-md:right-2.5 max-md:bottom-2.5 max-md:left-2.5 max-md:top-auto max-md:max-h-[68vh] max-md:w-auto max-md:max-w-none',
        !pos.docked && (pos.side === 'left' ? 'side-left' : 'side-right'),
        props.pinned && 'is-pinned'
      )}
    >
      {!pos.docked ? (
        <span className='gal-inspector-caret max-md:hidden' aria-hidden='true' />
      ) : null}
      <div className='flex max-h-[calc(100vh-80px)] flex-col overflow-hidden rounded-[5px] bg-[var(--gal-pop)]'>
        <ArtworkAuthorHeader
          artwork={art}
          actions={
            <>
              <Button
                type='button'
                variant='ghost'
                size='icon'
                className={cn(
                  'size-7 text-[var(--gal-muted)] hover:bg-[var(--gal-hover)] hover:text-[var(--gal-ink)]',
                  props.pinned && 'bg-[var(--gal-accent-soft)] text-[var(--gal-accent)]'
                )}
                aria-pressed={props.pinned}
                aria-label={t('Pin popup')}
                title={t('Pin popup (P)')}
                onClick={props.onTogglePin}
              >
                <Pin className='size-3.5' />
              </Button>
              <Button
                type='button'
                variant='ghost'
                size='icon'
                className='size-7 text-[var(--gal-muted)] hover:bg-[var(--gal-hover)] hover:text-[var(--gal-ink)]'
                aria-label={t('Close')}
                onClick={props.onClose}
              >
                <X className='size-3.5' />
              </Button>
            </>
          }
        />

        <div className='min-h-0 flex-initial overflow-y-auto px-3.5 py-3'>
          <MetadataSpecBody
            artwork={art}
            collection={props.collection}
            onSelectArtist={props.onSelectArtist}
            onToggleR18={
              props.onToggleR18 ? () => props.onToggleR18?.(art) : undefined
            }
          />
        </div>

        <div className='flex items-center justify-between border-t border-[var(--gal-line)] px-3.5 py-2 text-[11.5px]'>
          <div className='flex items-center gap-3.5'>
            <button
              type='button'
              className='text-[var(--gal-ink-2)] hover:text-[var(--gal-ink)]'
              onClick={() => void copyToClipboard(buildArtworkMetaJson(art))}
            >
              {t('Copy JSON')}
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
          <button
            type='button'
            className='font-medium text-[var(--gal-accent)] hover:underline hover:underline-offset-2'
            onClick={() => props.onOpenDetail(art)}
          >
            {t('View full')} ↗
          </button>
        </div>
      </div>
    </aside>
  )
}
