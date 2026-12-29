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

import { Dialog } from '@/components/dialog'

interface GalleryShortcutsDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function GalleryShortcutsDialog(props: GalleryShortcutsDialogProps) {
  const { t } = useTranslation()

  const rows: Array<{ keys: string; label: string }> = [
    { keys: '/', label: t('Focus search') },
    { keys: 'Enter', label: t('Open preview') },
    { keys: '← / →', label: t('Previous / Next artwork') },
    { keys: 'P', label: t('Pin popup') },
    { keys: 'F', label: t('Favorite') },
    { keys: 'C', label: t('Copy prompt') },
    { keys: 'D', label: t('Download original') },
    { keys: 'R', label: t('Toggle R18 rating') },
    { keys: 'B', label: t('Blur R18') },
    { keys: 'Ctrl / ⌘ + A', label: t('Select all') },
    { keys: 'Ctrl / ⌘ + Click', label: t('Toggle selection') },
    { keys: 'Shift + Click', label: t('Select range') },
    { keys: 'Delete', label: t('Delete selected or hovered artwork') },
    { keys: 'Esc', label: t('Close preview or clear selection') },
    { keys: '?', label: t('Keyboard shortcuts') },
  ]

  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={t('Keyboard shortcuts')}
      contentClassName='sm:max-w-[440px]'
      contentHeight='auto'
    >
      <dl className='m-0 divide-y divide-border text-xs'>
        {rows.map((row) => (
          <div
            key={row.keys}
            className='flex items-center justify-between gap-4 py-2'
          >
            <dt className='text-muted-foreground'>{row.label}</dt>
            <dd className='m-0 shrink-0'>
              <kbd className='rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground'>
                {row.keys}
              </kbd>
            </dd>
          </div>
        ))}
      </dl>
    </Dialog>
  )
}
