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

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'

import type { GalleryCollection } from '../types'

interface BatchActionBarProps {
  selectedCount: number
  totalCount: number
  myGalleries: GalleryCollection[]
  onSelectAll: () => void
  onMove: (galleryId: number | null) => void
  onDelete: () => void
  onClear: () => void
}

const UNCATEGORIZED_VALUE = '__none__'

export function BatchActionBar(props: BatchActionBarProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [target, setTarget] = useState<string>(UNCATEGORIZED_VALUE)

  if (props.selectedCount <= 0) return null

  const targetLabel =
    target === UNCATEGORIZED_VALUE
      ? t('Uncategorized')
      : (props.myGalleries.find((g) => String(g.id) === target)?.name ??
        t('Uncategorized'))

  return (
    <div className='fixed bottom-5 left-1/2 z-50 flex max-w-[calc(100vw-24px)] -translate-x-1/2 items-center gap-2.5 overflow-x-auto rounded border border-[var(--gal-line-strong)] bg-[var(--gal-pop)] px-3.5 py-2 text-xs whitespace-nowrap shadow-[var(--gal-shadow-pop)]'>
      <span>
        {t('Selected')}{' '}
        <strong className='font-mono'>
          {formatNumber(props.selectedCount, locale)}
        </strong>
      </span>
      {props.selectedCount < props.totalCount ? (
        <Button
          type='button'
          variant='ghost'
          size='sm'
          className='h-7 px-2 text-xs text-muted-foreground hover:text-foreground'
          onClick={props.onSelectAll}
        >
          {t('Select all')}
        </Button>
      ) : null}
      <Select
        value={target}
        onValueChange={(value) => {
          if (value) setTarget(value)
        }}
      >
        <SelectTrigger className='h-7 min-w-[130px] text-xs'>
          <SelectValue>{targetLabel}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={UNCATEGORIZED_VALUE}>
            {t('Uncategorized')}
          </SelectItem>
          {props.myGalleries.map((gal) => (
            <SelectItem key={gal.id} value={String(gal.id)}>
              {gal.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button
        type='button'
        variant='ghost'
        size='sm'
        className='h-7 px-2 text-xs font-semibold text-[var(--gal-accent)]'
        onClick={() =>
          props.onMove(target === UNCATEGORIZED_VALUE ? null : Number(target))
        }
      >
        {t('Move')}
      </Button>
      <Button
        type='button'
        variant='ghost'
        size='sm'
        className='h-7 px-2 text-xs text-destructive'
        onClick={props.onDelete}
      >
        {t('Remove')}
      </Button>
      <Button
        type='button'
        variant='ghost'
        size='sm'
        className='h-7 px-2 text-xs text-muted-foreground'
        onClick={props.onClear}
      >
        {t('Cancel')}
      </Button>
    </div>
  )
}
