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

import { AlertCircle, Upload } from 'lucide-react'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Progress } from '@/components/ui/progress'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

import { formatStorageBytes } from '../lib/format'
import { gatherDroppedFiles } from '../lib/zip-extract'
import type {
  GalleryCollection,
  GalleryQuota,
  GalleryVisibility,
  PendingUploadItem,
} from '../types'

export interface UploadProgressState {
  percent: number
  processedItems: number
  totalItems: number
  uploadedBytes: number
  totalBytes: number
}

interface UploadDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  myGalleries: GalleryCollection[]
  targetGalleryId: number | null
  visibility: GalleryVisibility
  forceR18: boolean
  autoCreateGallery: boolean
  preserveMetadata: boolean
  dedup: boolean
  queue: PendingUploadItem[]
  quota: GalleryQuota | null
  isUploading: boolean
  uploadProgress?: UploadProgressState | null
  onTargetGalleryChange: (galleryId: number | null) => void
  onVisibilityChange: (visibility: GalleryVisibility) => void
  onToggleForceR18: () => void
  onAutoCreateGalleryChange: (checked: boolean) => void
  onPreserveMetadataChange: (checked: boolean) => void
  onDedupChange: (checked: boolean) => void
  onToggleItemR18: (itemId: string) => void
  onClearQueue: () => void
  onAddEntries: (entries: Array<{ file: File; relPath: string }>) => void
  onConfirmUpload: () => void
}

const UNCATEGORIZED_VALUE = '__none__'

export function UploadDialog(props: UploadDialogProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [dragOver, setDragOver] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const folderInputRef = useRef<HTMLInputElement | null>(null)
  const archiveInputRef = useRef<HTMLInputElement | null>(null)

  const readyCount = props.queue.filter((it) => !it.skippedReason).length
  const r18Count = props.queue.filter(
    (it) => !it.skippedReason && it.isR18
  ).length
  const totalQueuedBytes = props.queue
    .filter((it) => !it.skippedReason)
    .reduce((acc, it) => acc + it.bytes, 0)

  const quotaHint = (() => {
    if (!props.quota) return null
    if (props.visibility === 'private') {
      return t('Private remaining: {{size}}', {
        size: formatStorageBytes(props.quota.private_remaining_bytes, locale),
      })
    }
    return t('Public remaining: {{size}}', {
      size: formatStorageBytes(props.quota.public_remaining_bytes, locale),
    })
  })()

  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={t('Upload artworks')}
      contentClassName='sm:max-w-[580px]'
      footer={
        <div className='flex w-full flex-wrap items-center justify-between gap-2'>
          <span className='font-mono text-[11px] text-muted-foreground'>
            {quotaHint ?? t('Max 20 MB per image · 100 MB per archive')}
          </span>
          <div className='flex items-center gap-2'>
            <Button
              type='button'
              variant='outline'
              size='sm'
              onClick={() => props.onOpenChange(false)}
            >
              {t('Cancel')}
            </Button>
            <Button
              type='button'
              size='sm'
              disabled={readyCount === 0}
              onClick={props.onConfirmUpload}
            >
              {t('Add to queue ({{count}})', {
                count: formatNumber(readyCount, locale),
              })}
            </Button>
          </div>
        </div>
      }
    >
      <div className='grid gap-4'>
        <div
          onDragOver={(event) => {
            event.preventDefault()
            event.stopPropagation()
            setDragOver(true)
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(event) => {
            event.preventDefault()
            event.stopPropagation()
            setDragOver(false)
            void gatherDroppedFiles(event.dataTransfer).then((entries) => {
              if (entries.length > 0) props.onAddEntries(entries)
            })
          }}
          className={cn(
            'grid justify-items-center gap-3 rounded-md border border-dashed border-border bg-muted/40 px-5 py-7 text-center transition-colors',
            dragOver && 'border-foreground bg-muted'
          )}
        >
          <Upload className='size-5 text-muted-foreground' aria-hidden='true' />
          <div className='grid gap-1'>
            <strong className='text-sm font-medium'>
              {t('Drop images, folders, ZIP/TAR, or paste with Ctrl+V')}
            </strong>
            <span className='max-w-md text-xs text-muted-foreground'>
              {t(
                'Extracts NovelAI PNG metadata and ZIP archives locally in your browser; TAR/TAR.GZ archives import on the server.'
              )}
            </span>
          </div>
          <div className='flex flex-wrap justify-center gap-2'>
            <Button
              type='button'
              size='sm'
              onClick={() => fileInputRef.current?.click()}
            >
              {t('Select images')}
            </Button>
            <Button
              type='button'
              variant='outline'
              size='sm'
              onClick={() => folderInputRef.current?.click()}
            >
              {t('Select folder')}
            </Button>
            <Button
              type='button'
              variant='outline'
              size='sm'
              onClick={() => archiveInputRef.current?.click()}
            >
              {t('Select archive')}
            </Button>
          </div>
          <input
            ref={fileInputRef}
            type='file'
            accept='image/png,image/jpeg,image/webp,image/gif'
            multiple
            className='hidden'
            onChange={(event) => {
              const files = [...(event.target.files ?? [])]
              event.target.value = ''
              if (files.length > 0) {
                props.onAddEntries(files.map((file) => ({ file, relPath: file.name })))
              }
            }}
          />
          <input
            ref={(el) => {
              folderInputRef.current = el
              if (el) {
                el.setAttribute('webkitdirectory', '')
                el.setAttribute('directory', '')
              }
            }}
            type='file'
            multiple
            className='hidden'
            onChange={(event) => {
              const files = [...(event.target.files ?? [])]
              event.target.value = ''
              if (files.length > 0) {
                props.onAddEntries(
                  files.map((file) => ({
                    file,
                    relPath: file.webkitRelativePath || file.name,
                  }))
                )
              }
            }}
          />
          <input
            ref={archiveInputRef}
            type='file'
            accept='.zip,.tar,.gz,.tgz'
            multiple
            className='hidden'
            onChange={(event) => {
              const files = [...(event.target.files ?? [])]
              event.target.value = ''
              if (files.length > 0) {
                props.onAddEntries(files.map((file) => ({ file, relPath: file.name })))
              }
            }}
          />
        </div>

        <div className='grid grid-cols-1 gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end'>
          <div className='grid gap-1.5'>
            <Label htmlFor='gal-upload-target'>{t('Target gallery')}</Label>
            <Select
              value={
                props.targetGalleryId != null
                  ? String(props.targetGalleryId)
                  : UNCATEGORIZED_VALUE
              }
              onValueChange={(value) => {
                if (!value || value === UNCATEGORIZED_VALUE) {
                  props.onTargetGalleryChange(null)
                  return
                }
                props.onTargetGalleryChange(Number(value))
              }}
            >
              <SelectTrigger id='gal-upload-target'>
                <SelectValue>
                  {props.myGalleries.find((g) => g.id === props.targetGalleryId)
                    ?.name ?? t('Uncategorized')}
                </SelectValue>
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
          </div>

          <div className='grid gap-1.5'>
            <Label htmlFor='gal-upload-vis'>{t('Visibility')}</Label>
            <Select
              value={props.visibility}
              onValueChange={(value) => {
                if (value === 'public' || value === 'private') {
                  props.onVisibilityChange(value)
                }
              }}
            >
              <SelectTrigger id='gal-upload-vis'>
                <SelectValue>
                  {props.visibility === 'private'
                    ? t('Private (1 GB cap)')
                    : t('Public')}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value='public'>{t('Public')}</SelectItem>
                <SelectItem value='private'>{t('Private (1 GB cap)')}</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className='grid gap-1.5'>
            <Label>{t('Rating')}</Label>
            <Button
              type='button'
              variant='outline'
              aria-pressed={props.forceR18}
              onClick={props.onToggleForceR18}
              className={cn(
                'h-9 gap-1.5 px-3 font-mono text-xs font-semibold',
                props.forceR18 &&
                  'border-destructive bg-destructive/10 text-destructive hover:bg-destructive/15'
              )}
            >
              <span
                aria-hidden='true'
                className={cn(
                  'size-1.5 rounded-full bg-muted-foreground/50',
                  props.forceR18 && 'bg-destructive'
                )}
              />
              R18
            </Button>
          </div>
        </div>

        <div className='grid gap-2'>
          <label className='flex cursor-pointer items-center gap-2 text-xs text-muted-foreground'>
            <Checkbox
              checked={props.autoCreateGallery}
              onCheckedChange={(checked) =>
                props.onAutoCreateGalleryChange(Boolean(checked))
              }
            />
            <span>{t('Auto-create galleries from dropped folder or ZIP names')}</span>
          </label>
          <label className='flex cursor-pointer items-center gap-2 text-xs text-muted-foreground'>
            <Checkbox
              checked={props.preserveMetadata}
              onCheckedChange={(checked) =>
                props.onPreserveMetadataChange(Boolean(checked))
              }
            />
            <span>{t('Preserve NovelAI PNG metadata')}</span>
          </label>
          <label className='flex cursor-pointer items-center gap-2 text-xs text-muted-foreground'>
            <Checkbox
              checked={props.dedup}
              onCheckedChange={(checked) => props.onDedupChange(Boolean(checked))}
            />
            <span>{t('Skip duplicate files in my uploads (SHA-256)')}</span>
          </label>
          <p className='text-[11px] text-muted-foreground'>
            {t(
              'Uploads continue in the background queue so you can switch galleries and queue more files right away.'
            )}
          </p>
        </div>

        {props.uploadProgress ? (
          <div className='grid gap-1.5 rounded-md border border-border bg-muted/35 px-3 py-2.5'>
            <div className='flex items-center justify-between gap-2 text-xs'>
              <span className='font-medium text-foreground'>
                {props.isUploading
                  ? t('Uploading {{done}} / {{total}}', {
                      done: formatNumber(
                        props.uploadProgress.processedItems,
                        locale
                      ),
                      total: formatNumber(
                        props.uploadProgress.totalItems,
                        locale
                      ),
                    })
                  : t('Done')}
              </span>
              <span className='font-mono text-[11px] text-muted-foreground tabular-nums'>
                {formatStorageBytes(props.uploadProgress.uploadedBytes, locale)}{' '}
                / {formatStorageBytes(props.uploadProgress.totalBytes, locale)} ·{' '}
                {props.uploadProgress.percent}%
              </span>
            </div>
            <Progress value={props.uploadProgress.percent} className='gap-0' />
          </div>
        ) : null}

        {props.queue.length > 0 ? (
          <div className='grid gap-2 border-t pt-3'>
            <div className='flex items-center justify-between text-xs text-muted-foreground'>
              <span>
                {t('{{total}} items · {{ready}} ready · {{size}}', {
                  total: formatNumber(props.queue.length, locale),
                  ready: formatNumber(readyCount, locale),
                  size: formatStorageBytes(totalQueuedBytes, locale),
                })}
                {r18Count > 0
                  ? ` · R18 ${formatNumber(r18Count, locale)}`
                  : ''}
              </span>
              <Button
                type='button'
                variant='ghost'
                size='sm'
                disabled={props.isUploading}
                onClick={props.onClearQueue}
                className='h-6 px-2 text-xs'
              >
                {t('Clear')}
              </Button>
            </div>
            <div className='max-h-[190px] divide-y overflow-y-auto'>
              {props.queue.map((item) => {
                let statusText = item.kind === 'archive' ? t('Archive') : t('Ready')
                if (item.uploadStatus === 'uploading') statusText = t('Uploading...')
                if (item.uploadStatus === 'created') statusText = t('Done')
                if (item.uploadStatus === 'dup') statusText = t('Duplicate')
                if (item.uploadStatus === 'error') statusText = t('Failed')
                if (item.skippedReason) statusText = t('Skipped')

                return (
                  <div
                    key={item.id}
                    className='flex items-center gap-2.5 py-2 text-xs'
                  >
                    <div className='grid size-8 shrink-0 place-items-center overflow-hidden rounded-[2px] bg-muted'>
                      {item.previewUrl ? (
                        <img
                          src={item.previewUrl}
                          alt=''
                          className='size-full object-cover'
                        />
                      ) : (
                        <AlertCircle className='size-3.5 text-muted-foreground' />
                      )}
                    </div>
                    <div className='min-w-0 flex-1'>
                      <div className='truncate font-medium'>{item.name}</div>
                      <div className='truncate font-mono text-[11px] text-muted-foreground'>
                        {item.skippedReason ||
                          item.uploadMessage ||
                          `${
                            item.width > 0 ? `${item.width}×${item.height} · ` : ''
                          }${formatStorageBytes(item.bytes, locale)}${
                            item.suggestedGallery
                              ? ` · ${item.suggestedGallery}`
                              : ''
                          }`}
                      </div>
                    </div>
                    {!item.skippedReason ? (
                      <button
                        type='button'
                        aria-pressed={item.isR18}
                        disabled={props.isUploading}
                        onClick={() => props.onToggleItemR18(item.id)}
                        className={cn(
                          'rounded-[2px] border border-border px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground',
                          item.isR18 &&
                            'border-destructive bg-destructive/10 text-destructive'
                        )}
                      >
                        R18
                      </button>
                    ) : null}
                    <span
                      className={cn(
                        'shrink-0 font-mono text-[10.5px]',
                        item.uploadStatus === 'error' || item.skippedReason
                          ? 'text-destructive'
                          : 'text-muted-foreground'
                      )}
                    >
                      {statusText}
                    </span>
                  </div>
                )
              })}
            </div>
          </div>
        ) : null}
      </div>
    </Dialog>
  )
}
