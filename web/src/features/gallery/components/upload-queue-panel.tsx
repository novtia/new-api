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
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Loader2,
  X,
} from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

import { formatStorageBytes } from '../lib/format'
import type { GalleryVisibility, PendingUploadItem } from '../types'

export type UploadJobStatus =
  | 'queued'
  | 'uploading'
  | 'done'
  | 'partial'
  | 'error'

export interface UploadQueueJob {
  id: string
  targetGalleryId: number | null
  targetLabel: string
  visibility: GalleryVisibility
  autoCreateGallery: boolean
  preserveMetadata: boolean
  dedup: boolean
  items: PendingUploadItem[]
  status: UploadJobStatus
  percent: number
  processedItems: number
  totalItems: number
  uploadedBytes: number
  totalBytes: number
  createdCount: number
  dupCount: number
  failedCount: number
  errorMessage?: string
  createdAt: number
}

interface UploadQueuePanelProps {
  jobs: UploadQueueJob[]
  liftAboveBatchBar?: boolean
  onSelectGallery: (galleryId: number) => void
  onRemoveJob: (jobId: string) => void
  onClearFinished: () => void
  onResumePaused?: () => void
  paused?: boolean
}

function JobStatusIcon(props: { status: UploadJobStatus }) {
  if (props.status === 'uploading') {
    return (
      <Loader2
        className='size-3.5 shrink-0 animate-spin text-foreground'
        aria-hidden='true'
      />
    )
  }
  if (props.status === 'queued') {
    return (
      <Clock
        className='size-3.5 shrink-0 text-muted-foreground'
        aria-hidden='true'
      />
    )
  }
  if (props.status === 'done') {
    return (
      <CheckCircle2
        className='size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400'
        aria-hidden='true'
      />
    )
  }
  return (
    <AlertCircle
      className={cn(
        'size-3.5 shrink-0',
        props.status === 'error' ? 'text-destructive' : 'text-amber-600 dark:text-amber-400'
      )}
      aria-hidden='true'
    />
  )
}

function statusBadgeProps(
  status: UploadJobStatus,
  t: (key: string) => string
): { label: string; variant: 'default' | 'secondary' | 'outline' | 'destructive' | 'warning' } {
  switch (status) {
    case 'uploading':
      return { label: t('Uploading...'), variant: 'default' }
    case 'queued':
      return { label: t('Queued'), variant: 'secondary' }
    case 'done':
      return { label: t('Done'), variant: 'outline' }
    case 'partial':
      return { label: t('Partial'), variant: 'warning' }
    case 'error':
      return { label: t('Failed'), variant: 'destructive' }
  }
}

export function UploadQueuePanel(props: UploadQueuePanelProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [collapsed, setCollapsed] = useState(false)

  if (props.jobs.length === 0) return null

  const activeJob = props.jobs.find((job) => job.status === 'uploading')
  const queuedCount = props.jobs.filter((job) => job.status === 'queued').length
  const finishedCount = props.jobs.filter(
    (job) =>
      job.status === 'done' ||
      job.status === 'partial' ||
      job.status === 'error'
  ).length
  const hasRunning = Boolean(activeJob) || queuedCount > 0

  let headerText = t('Upload queue ({{count}})', {
    count: formatNumber(props.jobs.length, locale),
  })
  if (activeJob) {
    headerText = t('Uploading {{done}} / {{total}}', {
      done: formatNumber(activeJob.processedItems, locale),
      total: formatNumber(activeJob.totalItems, locale),
    })
    if (queuedCount > 0) {
      headerText += ` · ${t('{{count}} queued', {
        count: formatNumber(queuedCount, locale),
      })}`
    }
  } else if (props.paused && queuedCount > 0) {
    headerText = t('Queue paused · {{count}} pending', {
      count: formatNumber(queuedCount, locale),
    })
  } else if (finishedCount === props.jobs.length) {
    headerText = t('{{count}} upload jobs finished', {
      count: formatNumber(finishedCount, locale),
    })
  }

  return (
    <aside
      aria-label={t('Background upload queue')}
      className={cn(
        'fixed right-4 z-40 w-[min(360px,calc(100vw-32px))] overflow-hidden rounded-xl border border-border bg-background/95 shadow-[0_12px_36px_-12px_rgba(17,18,26,0.2)] backdrop-blur-md transition-[bottom] duration-200',
        props.liftAboveBatchBar ? 'bottom-20' : 'bottom-4'
      )}
    >
      <div className='flex h-10 items-center justify-between gap-2 border-b border-border/70 px-3'>
        <button
          type='button'
          onClick={() => setCollapsed((prev) => !prev)}
          className='flex min-w-0 flex-1 items-center gap-2 text-left text-xs font-medium text-foreground'
          aria-expanded={!collapsed}
        >
          {activeJob ? (
            <Loader2
              className='size-3.5 shrink-0 animate-spin text-foreground'
              aria-hidden='true'
            />
          ) : (
            <CheckCircle2
              className='size-3.5 shrink-0 text-muted-foreground'
              aria-hidden='true'
            />
          )}
          <span className='truncate'>{headerText}</span>
          {activeJob ? (
            <span className='shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums'>
              {activeJob.percent}%
            </span>
          ) : null}
        </button>

        <div className='flex shrink-0 items-center gap-1'>
          {props.paused && queuedCount > 0 && props.onResumePaused ? (
            <Button
              type='button'
              variant='secondary'
              size='xs'
              onClick={props.onResumePaused}
            >
              {t('Resume')}
            </Button>
          ) : null}
          {finishedCount > 0 ? (
            <Button
              type='button'
              variant='ghost'
              size='xs'
              onClick={props.onClearFinished}
              className='text-muted-foreground hover:text-foreground'
            >
              {hasRunning ? t('Clear done') : t('Clear')}
            </Button>
          ) : null}
          <Button
            type='button'
            variant='ghost'
            size='icon-xs'
            aria-label={
              collapsed ? t('Expand upload queue') : t('Collapse upload queue')
            }
            onClick={() => setCollapsed((prev) => !prev)}
          >
            {collapsed ? (
              <ChevronUp className='size-3.5' aria-hidden='true' />
            ) : (
              <ChevronDown className='size-3.5' aria-hidden='true' />
            )}
          </Button>
        </div>
      </div>

      {!collapsed ? (
        <div className='max-h-[260px] divide-y divide-border/60 overflow-y-auto'>
          {props.jobs.map((job) => {
            const badge = statusBadgeProps(job.status, t)
            const canRemove = job.status !== 'uploading'
            const isFinished =
              job.status === 'done' ||
              job.status === 'partial' ||
              job.status === 'error'
            let detailText = ''
            if (isFinished) {
              const parts: string[] = []
              if (job.createdCount > 0) {
                parts.push(
                  t('{{count}} uploaded', {
                    count: formatNumber(job.createdCount, locale),
                  })
                )
              }
              if (job.dupCount > 0) {
                parts.push(
                  t('{{count}} duplicates skipped', {
                    count: formatNumber(job.dupCount, locale),
                  })
                )
              }
              if (job.failedCount > 0) {
                parts.push(
                  t('{{count}} failed', {
                    count: formatNumber(job.failedCount, locale),
                  })
                )
              }
              detailText =
                parts.join(' · ') ||
                job.errorMessage ||
                t('{{count}} items', {
                  count: formatNumber(job.totalItems, locale),
                })
            } else {
              detailText = `${formatNumber(job.processedItems, locale)} / ${formatNumber(job.totalItems, locale)} · ${formatStorageBytes(job.uploadedBytes, locale)} / ${formatStorageBytes(job.totalBytes, locale)}`
            }

            return (
              <div key={job.id} className='grid gap-1.5 px-3 py-2.5 text-xs'>
                <div className='flex items-center justify-between gap-2'>
                  <div className='flex min-w-0 flex-1 items-center gap-1.5'>
                    <JobStatusIcon status={job.status} />
                    {job.targetGalleryId != null ? (
                      <button
                        type='button'
                        onClick={() => {
                          if (job.targetGalleryId != null) {
                            props.onSelectGallery(job.targetGalleryId)
                          }
                        }}
                        className='truncate font-medium text-foreground hover:underline'
                        title={job.targetLabel}
                      >
                        {job.targetLabel}
                      </button>
                    ) : (
                      <span
                        className='truncate font-medium text-foreground'
                        title={job.targetLabel}
                      >
                        {job.targetLabel}
                      </span>
                    )}
                  </div>
                  <div className='flex shrink-0 items-center gap-1.5'>
                    <Badge variant={badge.variant}>{badge.label}</Badge>
                    {canRemove ? (
                      <Button
                        type='button'
                        variant='ghost'
                        size='icon-xs'
                        aria-label={t('Remove upload job {{name}}', {
                          name: job.targetLabel,
                        })}
                        onClick={() => props.onRemoveJob(job.id)}
                      >
                        <X className='size-3' aria-hidden='true' />
                      </Button>
                    ) : null}
                  </div>
                </div>

                {job.status === 'uploading' || job.status === 'queued' ? (
                  <Progress value={job.percent} className='gap-0' />
                ) : null}

                <div className='flex items-center justify-between gap-2 font-mono text-[10.5px] text-muted-foreground tabular-nums'>
                  <span className='truncate'>{detailText}</span>
                  {job.status === 'uploading' ? (
                    <span className='shrink-0'>{job.percent}%</span>
                  ) : null}
                </div>
              </div>
            )
          })}
        </div>
      ) : null}
    </aside>
  )
}
