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

import { LogOut, PanelLeft, Search, SlidersHorizontal, Upload, X } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { DiscordIcon } from '@/components/discord-icon'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { cn } from '@/lib/utils'

import {
  GALLERY_META_FILTERS,
  GALLERY_MODELS,
  GALLERY_RATIO_FILTERS,
} from '../constants'
import type { GalleryArtistItem, GalleryAuthUser } from '../types'

export interface GallerySearchBoxProps {
  search: string
  filterModels: string[]
  filterRatios: string[]
  filterMeta: string[]
  filterArtists: string[]
  availableArtists: GalleryArtistItem[]
  onSearchChange: (value: string) => void
  onToggleModel: (value: string) => void
  onToggleRatio: (value: string) => void
  onToggleMeta: (value: string) => void
  onToggleArtist: (value: string) => void
  onResetFilters: () => void
  compact?: boolean
}

export function GallerySearchBox(props: GallerySearchBoxProps) {
  const { t } = useTranslation()
  const searchRef = useRef<HTMLInputElement | null>(null)
  const activeCount =
    props.filterModels.length +
    props.filterRatios.length +
    props.filterMeta.length +
    props.filterArtists.length

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const inField =
        target != null && /INPUT|TEXTAREA|SELECT/.test(target.tagName)
      if (event.key !== '/' || inField) return
      const isScrolled = window.scrollY > 20
      if (Boolean(props.compact) !== isScrolled && isScrolled) return
      if (!isScrolled && props.compact) return
      const el = searchRef.current
      if (!el || el.offsetParent === null) return
      event.preventDefault()
      el.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [props.compact])

  return (
    <div
      role='search'
      className={cn(
        'flex items-center gap-2 transition-all',
        props.compact
          ? 'h-8 w-full max-w-[340px] rounded-xl border border-border/60 bg-background/70 px-2.5 backdrop-blur-md focus-within:border-border focus-within:bg-background focus-within:ring-2 focus-within:ring-foreground/5'
          : 'h-9 rounded-xl border border-[var(--gal-line)] bg-[var(--gal-pop)]/85 px-3 shadow-[0_1px_2px_rgba(17,18,26,0.03)] backdrop-blur-md focus-within:border-[var(--gal-line-strong)] focus-within:bg-[var(--gal-pop)] focus-within:ring-2 focus-within:ring-[var(--gal-accent-soft)]'
      )}
    >
      <Search
        className={cn(
          'size-3.5 shrink-0',
          props.compact ? 'text-muted-foreground' : 'text-[var(--gal-muted)]'
        )}
        aria-hidden='true'
      />
      <input
        ref={searchRef}
        type='search'
        value={props.search}
        onChange={(event) => props.onSearchChange(event.target.value)}
        placeholder={t('Search prompt, artist, seed, or filename...')}
        aria-label={t('Search gallery artworks')}
        className={cn(
          'min-w-0 flex-1 bg-transparent outline-none',
          props.compact
            ? 'text-xs text-foreground placeholder:text-muted-foreground'
            : 'text-[12.5px] text-[var(--gal-ink)] placeholder:text-[var(--gal-muted)]'
        )}
      />
      {props.search ? (
        <button
          type='button'
          aria-label={t('Clear search')}
          onClick={() => {
            props.onSearchChange('')
            searchRef.current?.focus()
          }}
          className='text-muted-foreground hover:text-foreground'
        >
          <X className='size-3.5' />
        </button>
      ) : (
        <span className='font-mono text-[10.5px] text-muted-foreground opacity-70 max-sm:hidden'>
          /
        </span>
      )}

      <Popover>
        <PopoverTrigger
          render={
            <button
              type='button'
              aria-label={t('Filters')}
              className={cn(
                'inline-flex h-[22px] items-center gap-1 rounded px-1.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground',
                activeCount > 0 && 'bg-foreground/10 text-foreground'
              )}
            />
          }
        >
          <SlidersHorizontal className='size-3' />
          {activeCount > 0 ? (
            <span className='font-mono'>{activeCount}</span>
          ) : null}
        </PopoverTrigger>
        <PopoverContent
          align='end'
          className='w-[min(440px,calc(100vw-32px))] gap-3.5 border-border bg-popover p-4 text-popover-foreground'
        >
          <div className='grid gap-1.5'>
            <div className='text-[10.5px] tracking-wider text-muted-foreground uppercase'>
              {t('Model')}
            </div>
            <div className='flex flex-wrap gap-x-3 gap-y-1'>
              {GALLERY_MODELS.map((model) => {
                const selected = props.filterModels.includes(model)
                return (
                  <button
                    key={model}
                    type='button'
                    aria-pressed={selected}
                    onClick={() => props.onToggleModel(model)}
                    className={cn(
                      'border-b border-transparent py-0.5 text-xs text-muted-foreground hover:text-foreground',
                      selected &&
                        'border-foreground font-medium text-foreground'
                    )}
                  >
                    {model}
                  </button>
                )
              })}
            </div>
          </div>

          <div className='grid gap-1.5'>
            <div className='text-[10.5px] tracking-wider text-muted-foreground uppercase'>
              {t('Aspect ratio')}
            </div>
            <div className='flex flex-wrap gap-x-3 gap-y-1'>
              {GALLERY_RATIO_FILTERS.map((ratio) => {
                const selected = props.filterRatios.includes(ratio.key)
                return (
                  <button
                    key={ratio.key}
                    type='button'
                    aria-pressed={selected}
                    onClick={() => props.onToggleRatio(ratio.key)}
                    className={cn(
                      'border-b border-transparent py-0.5 text-xs text-muted-foreground hover:text-foreground',
                      selected &&
                        'border-foreground font-medium text-foreground'
                    )}
                  >
                    {t(ratio.labelKey)}
                  </button>
                )
              })}
            </div>
          </div>

          <div className='grid gap-1.5'>
            <div className='text-[10.5px] tracking-wider text-muted-foreground uppercase'>
              {t('Metadata')}
            </div>
            <div className='flex flex-wrap gap-x-3 gap-y-1'>
              {GALLERY_META_FILTERS.map((meta) => {
                const selected = props.filterMeta.includes(meta.key)
                return (
                  <button
                    key={meta.key}
                    type='button'
                    aria-pressed={selected}
                    onClick={() => props.onToggleMeta(meta.key)}
                    className={cn(
                      'border-b border-transparent py-0.5 text-xs text-muted-foreground hover:text-foreground',
                      selected &&
                        'border-foreground font-medium text-foreground'
                    )}
                  >
                    {t(meta.labelKey)}
                  </button>
                )
              })}
            </div>
          </div>

          {props.availableArtists.length > 0 ? (
            <div className='grid gap-1.5'>
              <div className='text-[10.5px] tracking-wider text-muted-foreground uppercase'>
                {t('Artist')}
              </div>
              <div className='flex max-h-28 flex-wrap gap-x-3 gap-y-1 overflow-y-auto'>
                {props.availableArtists.map((artist) => {
                  const selected = props.filterArtists.includes(artist.name)
                  return (
                    <button
                      key={artist.name}
                      type='button'
                      aria-pressed={selected}
                      onClick={() => props.onToggleArtist(artist.name)}
                      className={cn(
                        'border-b border-transparent py-0.5 text-xs text-muted-foreground hover:text-foreground',
                        selected &&
                          'border-foreground font-medium text-foreground'
                      )}
                    >
                      {artist.name}
                    </button>
                  )
                })}
              </div>
            </div>
          ) : null}

          <div className='flex items-center justify-between border-t border-border pt-2.5'>
            <button
              type='button'
              onClick={props.onResetFilters}
              className='text-xs text-muted-foreground hover:text-foreground'
            >
              {t('Clear filters')}
            </button>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  )
}

interface GalleryTopbarProps extends GallerySearchBoxProps {
  authUser: GalleryAuthUser | null
  signingIn?: boolean
  onToggleSidebar: () => void
  onOpenUpload: () => void
  onSignIn: () => void
  onSignOut: () => void
}

export function GalleryTopbar(props: GalleryTopbarProps) {
  const { t } = useTranslation()
  const avatarInitial = (props.authUser?.display_name || '?')
    .trim()
    .charAt(0)
    .toUpperCase()

  return (
    <div className='grid h-11 shrink-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 max-sm:h-auto max-sm:grid-cols-[auto_1fr] max-sm:gap-y-2.5 md:grid-cols-[minmax(0,1fr)_minmax(260px,520px)_minmax(0,1fr)]'>
      <div className='flex min-w-0 items-center gap-2'>
        <Button
          type='button'
          variant='ghost'
          size='icon'
          className='size-8 shrink-0 rounded-lg border border-[var(--gal-line)] bg-[var(--gal-pop)]/80 text-[var(--gal-muted)] backdrop-blur-md hover:bg-[var(--gal-hover)] hover:text-[var(--gal-ink)]'
          aria-label={t('Toggle gallery sidebar')}
          onClick={props.onToggleSidebar}
        >
          <PanelLeft className='size-4' />
        </Button>
      </div>

      <div className='relative w-full min-w-0 max-sm:order-3 max-sm:col-span-2'>
        <GallerySearchBox
          search={props.search}
          filterModels={props.filterModels}
          filterRatios={props.filterRatios}
          filterMeta={props.filterMeta}
          filterArtists={props.filterArtists}
          availableArtists={props.availableArtists}
          onSearchChange={props.onSearchChange}
          onToggleModel={props.onToggleModel}
          onToggleRatio={props.onToggleRatio}
          onToggleMeta={props.onToggleMeta}
          onToggleArtist={props.onToggleArtist}
          onResetFilters={props.onResetFilters}
        />
      </div>

      <div className='flex items-center justify-end gap-2'>
        <Button
          type='button'
          size='sm'
          onClick={props.onOpenUpload}
          className='h-8 gap-1.5 rounded-lg bg-[var(--gal-accent)] px-3 text-xs font-semibold text-[var(--gal-accent-ink)] hover:opacity-90'
        >
          <Upload className='size-3.5' />
          <span>{t('Upload')}</span>
        </Button>
        {props.authUser ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  type='button'
                  variant='ghost'
                  size='icon'
                  className='size-8 rounded-full'
                  aria-label={t('Discord account menu')}
                />
              }
            >
              <Avatar
                size='sm'
                className='size-7 border border-[var(--gal-line-strong)]'
              >
                {props.authUser.avatar_url ? (
                  <AvatarImage src={props.authUser.avatar_url} alt='' />
                ) : null}
                <AvatarFallback className='bg-[var(--gal-field)] text-[11px] font-semibold text-[var(--gal-ink-2)]'>
                  {avatarInitial}
                </AvatarFallback>
              </Avatar>
            </DropdownMenuTrigger>
            <DropdownMenuContent align='end' className='w-52'>
              <DropdownMenuGroup>
                <DropdownMenuLabel className='flex flex-col gap-0.5 py-1.5'>
                  <span className='truncate text-sm font-medium text-[var(--gal-ink)]'>
                    {props.authUser.display_name}
                  </span>
                  <span className='truncate text-xs font-normal text-muted-foreground'>
                    @{props.authUser.username} · Discord
                  </span>
                </DropdownMenuLabel>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={props.onSignOut}>
                <LogOut className='size-4' />
                <span>{t('Sign out')}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <Button
            type='button'
            size='sm'
            disabled={props.signingIn}
            onClick={props.onSignIn}
            aria-label={t('Sign in with Discord')}
            className='h-8 gap-1.5 rounded-lg bg-[#4e5be6] px-2.5 text-xs font-medium text-white hover:bg-[#404cd4]'
          >
            <DiscordIcon className='size-3.5' />
            <span className='max-sm:hidden'>
              {props.signingIn ? t('Redirecting...') : t('Discord')}
            </span>
          </Button>
        )}
      </div>
    </div>
  )
}
