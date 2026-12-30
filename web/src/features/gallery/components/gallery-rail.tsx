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

import { Link } from '@tanstack/react-router'
import {
  Clock,
  LayoutGrid,
  Lock,
  Pencil,
  Plus,
  Puzzle,
  Star,
  X,
} from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Progress } from '@/components/ui/progress'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

import { formatStorageBytes } from '../lib/format'
import type { GalleryCollection, GalleryQuota } from '../types'

interface GalleryRailProps {
  open: boolean
  mobileOpen: boolean
  activeScope: string
  counts: { all: number; fav: number; recent: number }
  collections: GalleryCollection[]
  currentUserId: number | null
  quota: GalleryQuota | null
  blurR18: boolean
  onCloseMobile: () => void
  onSelectScope: (scope: string) => void
  onNewGallery: () => void
  onEditGallery: (collection: GalleryCollection) => void
  onDeleteGallery: (collection: GalleryCollection) => void
  onDropArtworkToGallery: (artworkId: number, galleryId: number) => void
  onDropFilesToGallery: (dataTransfer: DataTransfer, galleryId: number) => void
}

export function GalleryRail(props: GalleryRailProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [dropTargetId, setDropTargetId] = useState<number | null>(null)

  const myGalleries = props.collections.filter(
    (col) => props.currentUserId != null && col.owner_id === props.currentUserId
  )
  const communityGalleries = props.collections.filter(
    (col) =>
      col.visibility === 'public' &&
      (props.currentUserId == null || col.owner_id !== props.currentUserId)
  )

  const privatePct =
    props.quota && props.quota.private_limit_bytes > 0
      ? Math.min(
          100,
          (props.quota.private_used_bytes / props.quota.private_limit_bytes) * 100
        )
      : 0

  const discoverItems: Array<{
    id: string
    name: string
    count: number | null
    icon: typeof LayoutGrid
  }> = [
    { id: 'all', name: t('All artworks'), count: props.counts.all, icon: LayoutGrid },
    { id: 'fav', name: t('Favorites'), count: props.counts.fav, icon: Star },
    { id: 'recent', name: t('Recent uploads'), count: props.counts.recent, icon: Clock },
    { id: 'extension', name: t('Browser extension'), count: null, icon: Puzzle },
  ]

  const renderGalleryRow = (col: GalleryCollection) => {
    const isActive = props.activeScope === String(col.id)
    const isDropTarget = dropTargetId === col.id
    return (
      <div
        key={col.id}
        role='button'
        tabIndex={0}
        aria-current={isActive ? 'true' : undefined}
        onClick={() => {
          props.onSelectScope(String(col.id))
          props.onCloseMobile()
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            props.onSelectScope(String(col.id))
            props.onCloseMobile()
          }
        }}
        onDragOver={(event) => {
          if (!col.editable) return
          event.preventDefault()
          setDropTargetId(col.id)
        }}
        onDragLeave={() => {
          if (dropTargetId === col.id) setDropTargetId(null)
        }}
        onDrop={(event) => {
          if (!col.editable) return
          event.preventDefault()
          event.stopPropagation()
          setDropTargetId(null)
          const rawCardId = event.dataTransfer.getData('application/x-nai-card-id')
          if (rawCardId) {
            const artId = Number(rawCardId)
            if (Number.isFinite(artId) && artId > 0) {
              props.onDropArtworkToGallery(artId, col.id)
            }
            return
          }
          if (
            event.dataTransfer.files.length > 0 ||
            event.dataTransfer.items.length > 0
          ) {
            props.onDropFilesToGallery(event.dataTransfer, col.id)
          }
        }}
        className={cn(
          'group flex h-[30px] w-full cursor-pointer items-center gap-2 rounded-[3px] px-2 text-[12.5px] text-[var(--gal-ink-2)] transition-colors hover:bg-[var(--gal-hover)] hover:text-[var(--gal-ink)]',
          isActive &&
            'bg-[var(--gal-active)] font-medium text-[var(--gal-ink)]',
          isDropTarget &&
            'bg-[var(--gal-accent-soft)] text-[var(--gal-ink)] ring-1 ring-inset ring-[var(--gal-accent-dim)]'
        )}
      >
        <span className='grid size-3.5 shrink-0 place-items-center overflow-hidden rounded-[2px] bg-[var(--gal-field)] text-[var(--gal-muted)]'>
          {col.cover_url ? (
            <img
              src={col.cover_url}
              alt=''
              className={cn(
                'size-full object-cover',
                col.cover_is_r18 && props.blurR18 && 'scale-125 blur-[4px]'
              )}
            />
          ) : (
            <span className='text-[10px]'>·</span>
          )}
        </span>
        <span className='min-w-0 flex-1 truncate'>{col.name}</span>
        {col.visibility === 'private' ? (
          <Lock
            className='size-2.5 shrink-0 text-[var(--gal-muted)] opacity-75'
            aria-label={t('Private')}
          />
        ) : null}
        <span
          className={cn(
            'shrink-0 font-mono text-[11px] text-[var(--gal-muted)]',
            col.editable && 'group-hover:hidden'
          )}
        >
          {formatNumber(col.count, locale)}
        </span>
        {col.editable ? (
          <span className='hidden shrink-0 items-center gap-0.5 group-hover:inline-flex'>
            <button
              type='button'
              aria-label={t('Edit gallery')}
              onClick={(event) => {
                event.stopPropagation()
                props.onEditGallery(col)
              }}
              className='grid size-[18px] place-items-center rounded-[2px] text-[var(--gal-muted)] hover:bg-[var(--gal-hover)] hover:text-[var(--gal-ink)]'
            >
              <Pencil className='size-2.5' />
            </button>
            <button
              type='button'
              aria-label={t('Delete gallery')}
              onClick={(event) => {
                event.stopPropagation()
                props.onDeleteGallery(col)
              }}
              className='grid size-[18px] place-items-center rounded-[2px] text-[var(--gal-muted)] hover:bg-[var(--gal-hover)] hover:text-[var(--gal-r18)]'
            >
              <X className='size-3' />
            </button>
          </span>
        ) : null}
      </div>
    )
  }

  return (
    <>
      {props.mobileOpen ? (
        <div
          className='fixed inset-0 top-16 z-20 bg-[var(--gal-backdrop)] md:hidden'
          onClick={props.onCloseMobile}
          aria-hidden='true'
        />
      ) : null}

      <aside
        aria-label={t('Gallery sidebar')}
        className={cn(
          'flex w-[216px] shrink-0 flex-col overflow-hidden rounded-2xl border border-[var(--gal-line)] bg-[var(--gal-pop)]/85 shadow-[0_8px_28px_-14px_rgba(17,18,26,0.14),0_1px_3px_rgba(17,18,26,0.04)] backdrop-blur-2xl transition-transform duration-200 dark:shadow-[0_14px_40px_-14px_rgba(0,0,0,0.65)] md:sticky md:top-[76px] md:max-h-[calc(100svh-96px)] md:self-start',
          !props.open && 'md:hidden',
          'max-md:fixed max-md:top-[72px] max-md:bottom-3 max-md:left-3 max-md:z-30 max-md:w-[min(260px,82vw)] max-md:shadow-2xl',
          props.mobileOpen
            ? 'max-md:translate-x-0'
            : 'max-md:-translate-x-[calc(100%+24px)]'
        )}
      >
        <div className='gal-rail-scroll flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-3 py-4'>
          <div className='flex flex-col gap-0.5'>
            <div className='px-2 pb-1.5 text-[10.5px] tracking-wider text-[var(--gal-muted)] uppercase'>
              {t('Browse')}
            </div>
            {discoverItems.map((item) => {
              const Icon = item.icon
              const isActive = props.activeScope === item.id
              return (
                <button
                  key={item.id}
                  type='button'
                  aria-current={isActive ? 'true' : undefined}
                  onClick={() => {
                    props.onSelectScope(item.id)
                    props.onCloseMobile()
                  }}
                  className={cn(
                    'flex h-[30px] w-full items-center gap-2 rounded-[3px] px-2 text-left text-[12.5px] text-[var(--gal-ink-2)] transition-colors hover:bg-[var(--gal-hover)] hover:text-[var(--gal-ink)]',
                    isActive &&
                      'bg-[var(--gal-active)] font-medium text-[var(--gal-ink)]'
                  )}
                >
                  <Icon className='size-3.5 shrink-0 text-[var(--gal-muted)]' />
                  <span className='min-w-0 flex-1 truncate'>{item.name}</span>
                  {item.count !== null ? (
                    <span className='font-mono text-[11px] text-[var(--gal-muted)]'>
                      {formatNumber(item.count, locale)}
                    </span>
                  ) : null}
                </button>
              )
            })}
          </div>

          <div className='flex flex-col gap-0.5'>
            <div className='flex items-center justify-between px-2 pb-1.5 text-[10.5px] tracking-wider text-[var(--gal-muted)] uppercase'>
              <span>{t('My galleries')}</span>
              <button
                type='button'
                aria-label={t('New gallery')}
                title={t('New gallery')}
                onClick={props.onNewGallery}
                className='grid size-5 place-items-center rounded-[2px] text-[var(--gal-muted)] hover:bg-[var(--gal-hover)] hover:text-[var(--gal-ink)]'
              >
                <Plus className='size-3.5' />
              </button>
            </div>
            {myGalleries.length > 0 ? (
              myGalleries.map(renderGalleryRow)
            ) : (
              <div className='px-2 py-1 text-[11.5px] text-[var(--gal-muted)]'>
                {props.currentUserId
                  ? t('No galleries yet')
                  : t('Sign in to create galleries')}
              </div>
            )}
          </div>

          {communityGalleries.length > 0 ? (
            <div className='flex flex-col gap-0.5'>
              <div className='px-2 pb-1.5 text-[10.5px] tracking-wider text-[var(--gal-muted)] uppercase'>
                {t('Community featured')}
              </div>
              {communityGalleries.map(renderGalleryRow)}
            </div>
          ) : null}
        </div>

        <div className='grid gap-2 border-t border-[var(--gal-line)] px-4 py-3 text-[11px] text-[var(--gal-muted)]'>
          {props.quota ? (
            <>
              {props.currentUserId ? (
                <div className='grid gap-1'>
                  <div className='flex items-center justify-between gap-2'>
                    <span>{t('Private space')}</span>
                    <span className='font-mono'>
                      {formatStorageBytes(props.quota.private_used_bytes, locale)}{' '}
                      / {formatStorageBytes(props.quota.private_limit_bytes, locale)}
                    </span>
                  </div>
                  <Progress value={privatePct} className='gap-0' />
                </div>
              ) : null}
              <div className='flex items-center justify-between gap-2'>
                <span>{t('Public remaining')}</span>
                <span className='font-mono text-[var(--gal-ink-2)]'>
                  {formatStorageBytes(props.quota.public_remaining_bytes, locale)}
                </span>
              </div>
            </>
          ) : null}
          <Link
            to='/novelai'
            className='pt-0.5 text-[var(--gal-muted)] hover:text-[var(--gal-ink)]'
          >
            ← {t('NovelAI Pool')}
          </Link>
        </div>
      </aside>
    </>
  )
}
