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
import { useQuery } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { StatusBadge } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { requireServerSuccess } from '@/lib/server-error-message'
import { cn } from '@/lib/utils'

import { getNovelAIUpstreamSubscriptions } from '../api'
import type { NovelAIUpstreamSubscriptionItem } from '../types'

function resolveUpstreamErrorLabel(
  errorCode: string,
  t: (key: string) => string
): string {
  switch (errorCode) {
    case 'channel_key_empty':
    case 'channel_key_unavailable':
      return t('Channel key unavailable')
    case 'upstream_auth_failed':
      return t('Upstream authentication failed')
    case 'upstream_rate_limited':
      return t('Upstream rate limited')
    case 'upstream_server_error':
      return t('Upstream server error')
    case 'upstream_timeout':
      return t('Upstream request timed out')
    case 'response_too_large':
      return t('Upstream response exceeded size limit')
    case 'invalid_header_override':
      return t('Invalid channel header override')
    case 'invalid_response':
      return t('Invalid upstream response')
    default:
      return t('Unable to reach upstream')
  }
}

function getOpusProgressClass(item: NovelAIUpstreamSubscriptionItem): string {
  if (item.is_negative) return 'text-rose-500'
  const percent = item.opus_percent ?? 0
  if (percent <= 10) return 'text-rose-500'
  if (percent <= 30) return 'text-amber-500'
  return 'text-emerald-500'
}

export function NovelAIUpstreamBalanceCard() {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)

  const query = useQuery({
    queryKey: ['novelai', 'upstream-subscriptions'],
    queryFn: async () => {
      const res = requireServerSuccess(await getNovelAIUpstreamSubscriptions())
      return res.data?.items ?? []
    },
    staleTime: 60 * 1000,
    refetchOnWindowFocus: false,
  })

  const items = query.data ?? []

  let body = (
    <div className='grid gap-3 md:grid-cols-2 xl:grid-cols-3'>
      {items.map((item) => {
        const keyLabel =
          item.enabled_key_count > 1 && item.key_index > 0
            ? `${t('Key')} #${item.key_index}`
            : null
        let badgeVariant: 'danger' | 'success' | 'neutral' = 'neutral'
        let badgeLabel = t('Inactive')
        if (item.error) {
          badgeVariant = 'danger'
          badgeLabel = t('Error')
        } else if (item.active) {
          badgeVariant = 'success'
          badgeLabel =
            item.tier != null && item.tier >= 3 ? t('Opus') : t('Active')
        }

        return (
          <div
            key={`${item.channel_id}-${item.key_index}`}
            className='bg-muted/30 space-y-2 rounded-lg border p-3 text-xs'
          >
            <div className='flex items-start justify-between gap-2'>
              <div className='min-w-0'>
                <div className='truncate font-medium'>
                  {item.channel_name}
                  {keyLabel ? (
                    <span className='text-muted-foreground ml-1.5 font-normal'>
                      ({keyLabel})
                    </span>
                  ) : null}
                </div>
                <div className='text-muted-foreground truncate'>
                  #{item.channel_id}
                  {item.group ? ` · ${item.group}` : ''}
                </div>
              </div>
              <StatusBadge
                label={badgeLabel}
                variant={badgeVariant}
                copyable={false}
                className='shrink-0'
              />
            </div>

            {item.error ? (
              <p className='text-destructive'>
                {resolveUpstreamErrorLabel(item.error, t)}
              </p>
            ) : (
              <div className='space-y-2'>
                {item.opus_percent != null ? (
                  <div className='space-y-1'>
                    <div className='flex items-center justify-between gap-2 tabular-nums'>
                      <span className='text-muted-foreground'>
                        {t('Opus Usage Remaining')}
                      </span>
                      <span
                        className={cn(
                          'font-medium',
                          item.is_negative && 'text-destructive'
                        )}
                      >
                        {formatNumber(item.opus_percent, locale)}%
                        {item.purchased_usage_percent != null &&
                        item.purchased_usage_percent > 0 ? (
                          <span className='text-muted-foreground ml-1 font-normal'>
                            ({t('Extra')} +
                            {formatNumber(item.purchased_usage_percent, locale)}
                            %)
                          </span>
                        ) : null}
                      </span>
                    </div>
                    <Progress
                      value={item.opus_percent}
                      aria-label={t('Opus Usage Remaining')}
                      className={cn(
                        'w-full [&_[data-slot=progress-indicator]]:bg-current',
                        getOpusProgressClass(item)
                      )}
                    />
                  </div>
                ) : null}
                <dl className='grid grid-cols-2 gap-2 tabular-nums'>
                  <div>
                    <dt className='text-muted-foreground'>
                      {t('Fixed Anlas')}
                    </dt>
                    <dd className='font-medium'>
                      {item.fixed_training_steps_left != null
                        ? formatNumber(item.fixed_training_steps_left, locale)
                        : '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className='text-muted-foreground'>
                      {t('Purchased Anlas')}
                    </dt>
                    <dd className='font-medium'>
                      {item.purchased_training_steps != null
                        ? formatNumber(item.purchased_training_steps, locale)
                        : '—'}
                    </dd>
                  </div>
                </dl>
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
  if (query.isLoading) {
    body = <LoadingState inline size='sm' message={t('Loading...')} />
  } else if (query.isError) {
    body = (
      <ErrorState
        className='min-h-0 py-4'
        title={t('Failed to load upstream balance')}
        onRetry={() => query.refetch()}
      />
    )
  } else if (items.length === 0) {
    body = (
      <p className='text-muted-foreground text-xs'>
        {t('No enabled NovelAI channels found.')}
      </p>
    )
  }

  return (
    <Card size='sm' className='mb-4'>
      <CardHeader>
        <CardTitle>{t('Upstream Opus / Anlas Balance')}</CardTitle>
        <CardDescription>
          {t(
            'Live upstream NovelAI account balance across enabled channels; separate from each API key quota below.'
          )}
        </CardDescription>
        <CardAction>
          <Button
            type='button'
            variant='outline'
            size='sm'
            onClick={() => query.refetch()}
            disabled={query.isFetching}
          >
            <RefreshCw
              aria-hidden='true'
              className={cn('size-3.5', query.isFetching && 'animate-spin')}
            />
            {t('Refresh')}
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>{body}</CardContent>
    </Card>
  )
}
