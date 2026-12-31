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
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import { toIntlLocale } from '@/i18n/languages'
import {
  formatCountdown,
  formatPoolCount,
  formatPoolDateTime,
  formatPoolQuota,
} from '../lib/formatting'
import type { PublicPoolType, TokenUsageData } from '../types'

interface UsageReportSectionProps {
  poolType: PublicPoolType
  usage: TokenUsageData
  queriedAtSec: number
}

interface LedgerCell {
  label: string
  value: string
  sub: string
  percent?: number
  tone?: 'ok' | 'bad'
  countdownTarget?: number
}

function ResetCountdownValue(props: { targetSec: number }) {
  const [nowMs, setNowMs] = useState(() => Date.now())

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [])

  return <>{formatCountdown(props.targetSec, nowMs)}</>
}

export function UsageReportSection(props: UsageReportSectionProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const usage = props.usage
  const pp = usage.public_pool?.is_pool_child ? usage.public_pool : null
  const isNovelAI = props.poolType === 'novelai'

  let reportTitle = t('Quota Overview')
  if (pp) {
    reportTitle = isNovelAI
      ? t('Daily Image & Request Limits')
      : t('Daily Quota & Rate Limit')
  }

  let kindLabel = t('Standard Key')
  if (pp) {
    kindLabel = pp.pool_available
      ? t('Public Pool Key')
      : t('Public Pool Key · Exhausted')
  }

  const cells: LedgerCell[] = []
  if (pp && isNovelAI) {
    const imgCap = pp.daily_cap_images ?? 0
    const imgUsed = pp.daily_used_images ?? 0
    const reqCap = pp.daily_cap_count ?? 0
    const reqUsed = pp.daily_used_count ?? 0
    const imgLeft = Math.max(imgCap - imgUsed, 0)
    const reqLeft = Math.max(reqCap - reqUsed, 0)
    const imgPct =
      imgCap > 0 ? Math.min(100, Math.round((imgUsed / imgCap) * 100)) : undefined
    const reqPct =
      reqCap > 0 ? Math.min(100, Math.round((reqUsed / reqCap) * 100)) : undefined
    let imgTone: 'ok' | 'bad' | undefined
    if (imgCap > 0) {
      imgTone = imgLeft > 0 && pp.pool_available ? 'ok' : 'bad'
    }
    let reqTone: 'ok' | 'bad' | undefined
    if (reqCap > 0) {
      reqTone = reqLeft > 0 && pp.pool_available ? 'ok' : 'bad'
    }
    cells.push(
      {
        label: t('Remaining images today'),
        value:
          imgCap > 0
            ? t('{{value}} images', { value: formatPoolCount(imgLeft, locale) })
            : t('Unlimited'),
        tone: imgTone,
        sub:
          imgCap > 0
            ? `${t('Used')} ${formatPoolCount(imgUsed, locale)} / ${formatPoolCount(imgCap, locale)}`
            : `${t('Used today')} ${formatPoolCount(imgUsed, locale)}`,
        percent: imgPct,
      },
      {
        label: t('Remaining requests today'),
        value:
          reqCap > 0
            ? formatPoolCount(reqLeft, locale)
            : t('Unlimited'),
        tone: reqTone,
        sub:
          reqCap > 0
            ? `${t('Used')} ${formatPoolCount(reqUsed, locale)} / ${formatPoolCount(reqCap, locale)}`
            : `${t('Used today')} ${formatPoolCount(reqUsed, locale)}`,
        percent: reqPct,
      },
      {
        label: t('Images generated today'),
        value: formatPoolCount(imgUsed, locale),
        sub: `${t('Requests today')} ${formatPoolCount(reqUsed, locale)}`,
      },
      {
        label: t('Next reset'),
        value: '—',
        sub: t('00:00 Asia/Shanghai'),
        countdownTarget: pp.reset_at || undefined,
      }
    )
  } else if (pp) {
    const dailyCapQuota = pp.daily_cap_quota ?? 0
    const dailyUsedQuota = pp.daily_used_quota ?? 0
    const hourlyCapQuota = pp.hourly_cap_quota ?? 0
    const hourlyUsedQuota = pp.hourly_used_quota ?? 0
    const leftQuota = Math.max(dailyCapQuota - dailyUsedQuota, 0)
    const usedPct =
      dailyCapQuota > 0
        ? Math.min(100, Math.round((dailyUsedQuota / dailyCapQuota) * 100))
        : 0
    const hourPct =
      hourlyCapQuota > 0
        ? Math.min(100, Math.round((hourlyUsedQuota / hourlyCapQuota) * 100))
        : 0
    const reqPct =
      pp.daily_cap_count > 0
        ? Math.min(
            100,
            Math.round((pp.daily_used_count / pp.daily_cap_count) * 100)
          )
        : undefined

    const quotaCell: LedgerCell = {
      label: t('Remaining quota today'),
      value: formatPoolQuota(leftQuota, locale),
      tone: leftQuota > 0 && pp.pool_available ? 'ok' : 'bad',
      sub: `${t('Used')} ${formatPoolQuota(dailyUsedQuota, locale)}`,
      percent: usedPct,
    }
    const hourCell: LedgerCell = {
      label: t('Last 1 hour usage'),
      value: formatPoolQuota(hourlyUsedQuota, locale),
      sub: `${t('Limit')} ${formatPoolQuota(hourlyCapQuota, locale)}`,
      percent: hourPct,
    }
    const reqCell: LedgerCell = {
      label: t('Requests today'),
      value:
        pp.daily_cap_count > 0
          ? `${formatPoolCount(pp.daily_used_count, locale)} / ${formatPoolCount(pp.daily_cap_count, locale)}`
          : formatPoolCount(pp.daily_used_count, locale),
      sub:
        pp.daily_cap_count > 0
          ? t('{{value}} remaining', {
              value: formatPoolCount(
                Math.max(pp.daily_cap_count - pp.daily_used_count, 0),
                locale
              ),
            })
          : t('Unlimited'),
      percent: reqPct,
    }
    const resetCell: LedgerCell = {
      label: t('Next reset'),
      value: '—',
      sub: t('00:00 Asia/Shanghai'),
      countdownTarget: pp.reset_at || undefined,
    }
    cells.push(quotaCell, hourCell, reqCell, resetCell)
  } else if (isNovelAI) {
    const expTs = Number(usage.expires_at ?? 0)
    const expired = expTs > 0 && expTs * 1000 < Date.now()
    cells.push(
      {
        label: t('Key billing'),
        value: t('Opus / Anlas'),
        sub: t('Tracked upstream, never in USD'),
      },
      {
        label: t('Concurrency'),
        value: t('1 job'),
        sub: t('Native NovelAI endpoints'),
      },
      {
        label: t('Expiration'),
        value: expTs > 0 ? formatPoolDateTime(expTs).slice(0, 10) : t('Never'),
        tone: expired ? 'bad' : undefined,
        sub:
          expTs > 0
            ? `${formatPoolDateTime(expTs).slice(11)}${expired ? ` (${t('Expired')})` : ''}`
            : t('Valid indefinitely'),
      }
    )
  } else {
    const unlimited = Boolean(usage.unlimited_quota)
    const avail = Number(usage.total_available ?? 0)
    const total = Number(usage.total_granted ?? 0)
    const used = Number(usage.total_used ?? 0)
    const usedRatio =
      !unlimited && total > 0
        ? Math.min(100, Math.round((used / total) * 100))
        : undefined
    const expTs = Number(usage.expires_at ?? 0)
    const expired = expTs > 0 && expTs * 1000 < Date.now()

    cells.push(
      {
        label: t('Remaining quota'),
        value: unlimited ? t('Unlimited') : formatPoolQuota(avail, locale),
        tone: unlimited || avail > 0 ? 'ok' : 'bad',
        sub: unlimited
          ? t('No total cap')
          : `${t('Used')} ${formatPoolQuota(used, locale)}`,
        percent: usedRatio !== undefined ? 100 - usedRatio : undefined,
      },
      {
        label: t('Used'),
        value: formatPoolQuota(used, locale),
        sub:
          usedRatio !== undefined
            ? t('{{percent}}% of total', { percent: usedRatio })
            : t('Cumulative usage'),
        percent: usedRatio,
      },
      {
        label: t('Total quota'),
        value: unlimited ? t('Unlimited') : formatPoolQuota(total, locale),
        sub: t('Standard key'),
      },
      {
        label: t('Expiration'),
        value: expTs > 0 ? formatPoolDateTime(expTs).slice(0, 10) : t('Never'),
        tone: expired ? 'bad' : undefined,
        sub:
          expTs > 0
            ? `${formatPoolDateTime(expTs).slice(11)}${expired ? ` (${t('Expired')})` : ''}`
            : t('Valid indefinitely'),
      }
    )
  }

  const expTs = Number(usage.expires_at ?? 0)
  const expText =
    expTs > 0
      ? `${formatPoolDateTime(expTs)}${expTs * 1000 < Date.now() ? ` (${t('Expired')})` : ''}`
      : t('Never')

  const metaRows: Array<{ label: string; value: string }> = [
    { label: t('Name'), value: usage.name || '—' },
    { label: t('Expiration'), value: expText },
  ]
  if (pp) {
    metaRows.push({
      label: t('Quota reset'),
      value: `${formatPoolDateTime(pp.reset_at)} (${t('00:00 Asia/Shanghai')})`,
    })
    if (!isNovelAI) {
      metaRows.push({
        label: t('Last 1 hour'),
        value: `${formatPoolQuota(pp.hourly_used_quota ?? 0, locale)} / ${formatPoolQuota(pp.hourly_cap_quota ?? 0, locale)}`,
      })
    }
    metaRows.push(
      {
        label: t('Requests today'),
        value:
          pp.daily_cap_count > 0
            ? `${formatPoolCount(pp.daily_used_count, locale)} / ${formatPoolCount(pp.daily_cap_count, locale)}`
            : t('Unlimited'),
      },
      {
        label: t('Images today'),
        value:
          pp.daily_cap_images > 0
            ? `${formatPoolCount(pp.daily_used_images, locale)} / ${formatPoolCount(pp.daily_cap_images, locale)}`
            : t('Unlimited'),
      },
      {
        label: t('Pool status'),
        value: pp.pool_available
          ? t('Normal')
          : t('The public quota pool is exhausted. Please check back later.'),
      }
    )
  }

  const modelLimits =
    usage.model_limits_enabled && usage.model_limits
      ? Object.keys(usage.model_limits)
      : []

  return (
    <section
      id='public-pool-report'
      className='space-y-6'
      aria-label={t('Query result')}
    >
      <div className='border-border flex flex-wrap items-baseline justify-between gap-2 border-b pb-3'>
        <div className='flex flex-wrap items-baseline gap-2.5'>
          <h2 className='text-xl font-semibold tracking-tight'>
            {reportTitle}
          </h2>
          <Badge variant='outline' className='font-mono text-[11px]'>
            {kindLabel}
          </Badge>
        </div>
        <span className='text-muted-foreground font-mono text-xs'>
          {formatPoolDateTime(props.queriedAtSec)}
        </span>
      </div>

      <div className='grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4'>
        {cells.map((cell) => {
          let valueClass = 'text-2xl font-semibold tracking-tight tabular-nums'
          if (cell.tone === 'ok') valueClass += ' text-success'
          if (cell.tone === 'bad') valueClass += ' text-destructive'

          return (
            <Card key={cell.label} data-card-hover='false'>
              <CardContent className='space-y-2 pt-5 pb-5'>
                <div className='text-muted-foreground text-xs'>
                  {cell.label}
                </div>
                <div className={valueClass}>
                  {cell.countdownTarget ? (
                    <ResetCountdownValue targetSec={cell.countdownTarget} />
                  ) : (
                    cell.value
                  )}
                </div>
                <div className='text-muted-foreground text-xs tabular-nums'>
                  {cell.sub}
                </div>
                {cell.percent !== undefined && (
                  <Progress value={cell.percent} className='pt-1' />
                )}
              </CardContent>
            </Card>
          )
        })}
      </div>

      <div className='border-border grid grid-cols-1 gap-8 border-t border-b py-6 md:grid-cols-2'>
        <dl className='grid grid-cols-[120px_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-sm'>
          {metaRows.map((row) => (
            <div key={row.label} className='contents'>
              <dt className='text-muted-foreground'>{row.label}</dt>
              <dd className='min-w-0 break-words tabular-nums'>{row.value}</dd>
            </div>
          ))}
        </dl>

        <div className='space-y-2.5'>
          <div className='text-muted-foreground text-xs'>
            {t('Available models')}
          </div>
          {modelLimits.length > 0 ? (
            <>
              <div className='flex flex-wrap gap-1.5'>
                {modelLimits.map((model) => (
                  <Badge
                    key={model}
                    variant='secondary'
                    className='font-mono text-xs'
                  >
                    {model}
                  </Badge>
                ))}
              </div>
              <p className='text-muted-foreground text-xs'>
                {t('Restricted to {{count}} available models.', {
                  count: modelLimits.length,
                })}
              </p>
            </>
          ) : (
            <>
              <Badge variant='secondary' className='font-mono text-xs'>
                {t('Unlimited')}
              </Badge>
              <p className='text-muted-foreground text-xs'>
                {t(
                  'Actual available models depend on current channel configuration.'
                )}
              </p>
            </>
          )}
        </div>
      </div>
    </section>
  )
}
