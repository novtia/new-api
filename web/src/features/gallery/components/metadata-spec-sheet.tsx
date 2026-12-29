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

import { useTranslation } from 'react-i18next'

import { CopyButton } from '@/components/copy-button'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard'
import { toIntlLocale } from '@/i18n/languages'
import { formatTimestampRelative } from '@/lib/format'
import { cn } from '@/lib/utils'

import {
  formatAspectRatio,
  formatMegapixels,
  formatStorageBytes,
  splitWeightedPrompt,
} from '../lib/format'
import type { GalleryArtwork, GalleryCollection } from '../types'

interface ArtworkAuthorHeaderProps {
  artwork: GalleryArtwork
  actions?: React.ReactNode
}

export function ArtworkAuthorHeader(props: ArtworkAuthorHeaderProps) {
  const { i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const initial = (props.artwork.author_name || '?').trim().charAt(0).toUpperCase()

  return (
    <div className='flex items-start justify-between gap-2.5 border-b border-[var(--gal-line)] px-3.5 py-3'>
      <div className='min-w-0'>
        <div className='truncate text-[13.5px] leading-tight font-semibold tracking-tight text-[var(--gal-ink)]'>
          {props.artwork.title}
        </div>
        <div className='mt-0.5 truncate text-[11px] text-[var(--gal-muted)]'>
          {props.artwork.original_filename}
        </div>
        <div className='mt-2 flex min-w-0 items-center gap-2 text-[11.5px]'>
          <Avatar size='sm' className='size-5 border border-[var(--gal-line-strong)]'>
            {props.artwork.author_avatar_url ? (
              <AvatarImage src={props.artwork.author_avatar_url} alt='' />
            ) : null}
            <AvatarFallback className='bg-[var(--gal-field)] text-[10px] font-semibold text-[var(--gal-ink-2)]'>
              {initial}
            </AvatarFallback>
          </Avatar>
          <span className='truncate font-medium text-[var(--gal-ink)]'>
            {props.artwork.author_name}
          </span>
          <span className='shrink-0 text-[11px] text-[var(--gal-muted)]'>
            · {formatTimestampRelative(props.artwork.created_at, 'seconds', locale)}
          </span>
        </div>
      </div>
      {props.actions ? (
        <div className='flex shrink-0 items-center gap-0.5'>{props.actions}</div>
      ) : null}
    </div>
  )
}

interface MetadataSpecBodyProps {
  artwork: GalleryArtwork
  collection: GalleryCollection | null
  onSelectArtist: (artist: string) => void
  onToggleR18?: () => void
  promptMaxHeightClassName?: string
  undesiredMaxHeightClassName?: string
}

export function MetadataSpecBody(props: MetadataSpecBodyProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const { copyToClipboard } = useCopyToClipboard()
  const art = props.artwork
  const promptSegments = splitWeightedPrompt(art.prompt)
  const samplerText = art.noise_schedule
    ? `${art.sampler || '—'} / ${art.noise_schedule}`
    : art.sampler || '—'
  const paramsText = [
    art.steps != null ? `${art.steps} steps` : null,
    art.scale != null ? `CFG ${art.scale}` : null,
    art.cfg_rescale != null ? String(art.cfg_rescale) : null,
  ]
    .filter(Boolean)
    .join(' · ')
  const visibilityLabel =
    art.effective_visibility === 'private' ? t('Private') : t('Public')
  const fileLabel = `${formatStorageBytes(art.size_bytes, locale)} · ${
    props.collection ? props.collection.name : t('Uncategorized')
  } · ${visibilityLabel}`

  return (
    <div className='flex flex-col gap-3.5'>
      <dl className='m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3.5 text-[11.5px]'>
        <dt className='border-b border-[var(--gal-line)] py-1.5 text-[11px] whitespace-nowrap text-[var(--gal-muted)]'>
          {t('Model')}
        </dt>
        <dd className='m-0 border-b border-[var(--gal-line)] py-1.5 text-right font-mono break-words text-[var(--gal-ink)]'>
          {art.model || t('Unknown')}
        </dd>

        <dt className='border-b border-[var(--gal-line)] py-1.5 text-[11px] whitespace-nowrap text-[var(--gal-muted)]'>
          {t('Size')}
        </dt>
        <dd className='m-0 border-b border-[var(--gal-line)] py-1.5 text-right font-mono break-words text-[var(--gal-ink)]'>
          {art.width} × {art.height} · {formatAspectRatio(art.width, art.height)} ·{' '}
          {formatMegapixels(art.width, art.height, locale)}
        </dd>

        <dt className='border-b border-[var(--gal-line)] py-1.5 text-[11px] whitespace-nowrap text-[var(--gal-muted)]'>
          {t('Sampler')}
        </dt>
        <dd className='m-0 border-b border-[var(--gal-line)] py-1.5 text-right font-mono break-words text-[var(--gal-ink)]'>
          {samplerText}
        </dd>

        <dt className='border-b border-[var(--gal-line)] py-1.5 text-[11px] whitespace-nowrap text-[var(--gal-muted)]'>
          {t('Params')}
        </dt>
        <dd className='m-0 border-b border-[var(--gal-line)] py-1.5 text-right font-mono break-words text-[var(--gal-ink)]'>
          {paramsText || '—'}
        </dd>

        <dt className='border-b border-[var(--gal-line)] py-1.5 text-[11px] whitespace-nowrap text-[var(--gal-muted)]'>
          Seed
        </dt>
        <dd className='m-0 border-b border-[var(--gal-line)] py-1.5 text-right font-mono break-words text-[var(--gal-ink)]'>
          {art.seed ? (
            <button
              type='button'
              className='hover:underline hover:underline-offset-2'
              onClick={() => void copyToClipboard(art.seed)}
            >
              {art.seed}
            </button>
          ) : (
            '—'
          )}
        </dd>

        <dt className='border-b border-[var(--gal-line)] py-1.5 text-[11px] whitespace-nowrap text-[var(--gal-muted)]'>
          {t('File')}
        </dt>
        <dd className='m-0 border-b border-[var(--gal-line)] py-1.5 text-right font-mono break-words text-[var(--gal-ink)]'>
          {fileLabel}
        </dd>

        <dt className='border-b border-[var(--gal-line)] py-1.5 text-[11px] whitespace-nowrap text-[var(--gal-muted)]'>
          {t('Rating')}
        </dt>
        <dd className='m-0 border-b border-[var(--gal-line)] py-1.5 text-right font-mono text-[var(--gal-ink)]'>
          {props.onToggleR18 ? (
            <button
              type='button'
              onClick={props.onToggleR18}
              className={cn(
                'hover:underline hover:underline-offset-2',
                art.is_r18 && 'font-semibold text-[var(--gal-r18)]'
              )}
            >
              {art.is_r18 ? 'R18' : t('All ages')}
            </button>
          ) : (
            <span className={cn(art.is_r18 && 'font-semibold text-[var(--gal-r18)]')}>
              {art.is_r18 ? 'R18' : t('All ages')}
            </span>
          )}
        </dd>
      </dl>

      {art.artists.length > 0 ? (
        <div className='flex flex-col gap-1'>
          <div className='flex items-center justify-between text-[10.5px] tracking-wider text-[var(--gal-muted)] uppercase'>
            <span>{t('Artist')}</span>
            <CopyButton
              value={art.artists.join(', ')}
              size='sm'
              variant='ghost'
              className='h-5 px-1.5 text-[10.5px] text-[var(--gal-muted)]'
            >
              <span className='ml-1 normal-case'>{t('Copy')}</span>
            </CopyButton>
          </div>
          <div className='font-mono text-[11.5px] leading-relaxed text-[var(--gal-muted)]'>
            {art.artists.map((artist, idx) => (
              <span key={artist}>
                {idx > 0 ? ' · ' : null}
                <button
                  type='button'
                  className='text-[var(--gal-weight-ink)] hover:underline hover:underline-offset-2'
                  onClick={() => props.onSelectArtist(artist)}
                >
                  {artist}
                </button>
              </span>
            ))}
          </div>
        </div>
      ) : null}

      <div className='flex flex-col gap-1'>
        <div className='flex items-center justify-between text-[10.5px] tracking-wider text-[var(--gal-muted)] uppercase'>
          <span>Prompt</span>
          {art.prompt ? (
            <CopyButton
              value={art.prompt}
              size='sm'
              variant='ghost'
              className='h-5 px-1.5 text-[10.5px] text-[var(--gal-muted)]'
            >
              <span className='ml-1 normal-case'>{t('Copy')}</span>
            </CopyButton>
          ) : null}
        </div>
        <div
          className={cn(
            'overflow-y-auto border-l-[1.5px] border-[var(--gal-line-strong)] pl-2.5 font-mono text-[11px] leading-relaxed break-words whitespace-pre-wrap text-[var(--gal-ink-2)] select-text',
            props.promptMaxHeightClassName ?? 'max-h-[116px]'
          )}
        >
          {promptSegments.length > 0 ? (
            promptSegments.map((seg) =>
              seg.weighted ? (
                <span key={seg.offset} className='text-[var(--gal-weight-ink)]'>
                  {seg.text}
                </span>
              ) : (
                <span key={seg.offset}>{seg.text}</span>
              )
            )
          ) : (
            <span className='text-[var(--gal-muted)]'>{t('No metadata')}</span>
          )}
        </div>
      </div>

      {art.characters.length > 0 ? (
        <div className='flex flex-col gap-1.5'>
          <div className='text-[10.5px] tracking-wider text-[var(--gal-muted)] uppercase'>
            {t('Characters ({{count}})', { count: art.characters.length })}
          </div>
          {art.characters.map((ch) => (
            <div
              key={`${ch.name}-${ch.pos ?? ''}-${ch.prompt.slice(0, 24)}`}
              className='flex flex-col gap-0.5 border-l-[1.5px] border-[var(--gal-accent-dim)] py-1 pl-2.5 text-[11px]'
            >
              <div className='flex items-center justify-between text-[10.5px] text-[var(--gal-ink-2)]'>
                <span>{ch.name}</span>
                <span className='font-mono'>{ch.pos || 'auto'}</span>
              </div>
              <div className='font-mono break-words text-[var(--gal-muted)]'>
                {ch.prompt}
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {art.undesired ? (
        <div className='flex flex-col gap-1'>
          <div className='flex items-center justify-between text-[10.5px] tracking-wider text-[var(--gal-muted)] uppercase'>
            <span>Undesired</span>
            <CopyButton
              value={art.undesired}
              size='sm'
              variant='ghost'
              className='h-5 px-1.5 text-[10.5px] text-[var(--gal-muted)]'
            >
              <span className='ml-1 normal-case'>{t('Copy')}</span>
            </CopyButton>
          </div>
          <div
            className={cn(
              'overflow-y-auto border-l-[1.5px] border-[var(--gal-line)] pl-2.5 font-mono text-[11px] leading-relaxed break-words whitespace-pre-wrap text-[var(--gal-muted)] select-text',
              props.undesiredMaxHeightClassName ?? 'max-h-[60px]'
            )}
          >
            {art.undesired}
          </div>
        </div>
      ) : null}
    </div>
  )
}
