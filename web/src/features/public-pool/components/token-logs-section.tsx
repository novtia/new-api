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
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { StatusBadge } from '@/components/status-badge'
import { Progress } from '@/components/ui/progress'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { toIntlLocale } from '@/i18n/languages'

import { fetchNovelAIPoolRecentCalls } from '../contribution-api'
import type { NovelAIPoolRecentCall } from '../contribution-types'
import {
  aggregateLogsByModel,
  filterConsumeLogs,
  formatPoolCount,
  formatPoolDateTime,
  formatPoolQuota,
  sumLogsQuotaSince,
} from '../lib/formatting'
import type { PublicPoolType, TokenLogItem } from '../types'

interface TokenLogsSectionProps {
  poolType: PublicPoolType
  logs: TokenLogItem[]
  hasPoolSession?: boolean
  refreshKey?: number
}

interface ParsedNovelAILogMeta {
  imageCount: number
  imageSize: string
  billingSource: string
}

function parseNovelAILogMeta(item: TokenLogItem): ParsedNovelAILogMeta {
  let obj: Record<string, unknown> | null = null
  if (typeof item.other === 'string' && item.other.trim()) {
    try {
      const parsed = JSON.parse(item.other) as unknown
      if (parsed && typeof parsed === 'object') {
        obj = parsed as Record<string, unknown>
      }
    } catch {
      obj = null
    }
  } else if (item.other && typeof item.other === 'object') {
    obj = item.other
  }
  const imageCount =
    typeof obj?.image_count === 'number' && Number.isFinite(obj.image_count)
      ? obj.image_count
      : 0
  const imageSize = typeof obj?.image_size === 'string' ? obj.image_size : '—'
  const billingSource =
    typeof obj?.billing_source === 'string' ? obj.billing_source : ''
  return { imageCount, imageSize, billingSource }
}

export function TokenLogsSection(props: TokenLogsSectionProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [tab, setTab] = useState<'model' | 'recent'>('model')
  const [recentCalls, setRecentCalls] = useState<NovelAIPoolRecentCall[] | null>(
    null
  )
  const [recentLoading, setRecentLoading] = useState(false)
  const [recentError, setRecentError] = useState(false)
  const [recentReloadNonce, setRecentReloadNonce] = useState(0)
  const isNovelAI = props.poolType === 'novelai'
  const usePoolRecentCalls = isNovelAI && Boolean(props.hasPoolSession)

  useEffect(() => {
    if (!usePoolRecentCalls || tab !== 'recent') return
    let cancelled = false
    const loadRecentCalls = async () => {
      setRecentLoading(true)
      setRecentError(false)
      try {
        const items = await fetchNovelAIPoolRecentCalls()
        if (!cancelled) setRecentCalls(items)
      } catch {
        if (!cancelled) setRecentError(true)
      } finally {
        if (!cancelled) setRecentLoading(false)
      }
    }
    void loadRecentCalls()
    return () => {
      cancelled = true
    }
  }, [usePoolRecentCalls, tab, props.refreshKey, recentReloadNonce])

  const consumeLogs = useMemo(
    () => filterConsumeLogs(props.logs),
    [props.logs]
  )
  const modelRows = useMemo(
    () => aggregateLogsByModel(consumeLogs),
    [consumeLogs]
  )

  const novelAIModelRows = useMemo(() => {
    if (!isNovelAI) return []
    const map = new Map<string, { calls: number; images: number }>()
    let totalImages = 0
    for (const item of consumeLogs) {
      const model = item.model_name?.trim() || '—'
      const meta = parseNovelAILogMeta(item)
      const current = map.get(model) ?? { calls: 0, images: 0 }
      current.calls += 1
      current.images += meta.imageCount
      totalImages += meta.imageCount
      map.set(model, current)
    }
    return [...map.entries()]
      .map(([model, agg]) => ({
        model,
        calls: agg.calls,
        images: agg.images,
        percent:
          totalImages > 0 ? Math.round((agg.images / totalImages) * 100) : 0,
      }))
      .sort((a, b) => b.images - a.images || b.calls - a.calls)
  }, [consumeLogs, isNovelAI])

  const periodStats = useMemo(() => {
    const nowSec = Date.now() / 1000
    const startOfToday = new Date()
    startOfToday.setHours(0, 0, 0, 0)
    const todaySec = startOfToday.getTime() / 1000

    if (isNovelAI) {
      const sumImagesSince = (since: number) => {
        let images = 0
        let calls = 0
        for (const item of consumeLogs) {
          if (item.created_at >= since) {
            calls += 1
            images += parseNovelAILogMeta(item).imageCount
          }
        }
        return t('{{images}} img · {{calls}} req', {
          images: formatPoolCount(images, locale),
          calls: formatPoolCount(calls, locale),
        })
      }
      return [
        { label: t('Today'), value: sumImagesSince(todaySec) },
        { label: t('Last 7 days'), value: sumImagesSince(nowSec - 7 * 86400) },
        { label: t('Last 30 days'), value: sumImagesSince(nowSec - 30 * 86400) },
      ]
    }

    return [
      {
        label: t('Today'),
        value: formatPoolQuota(sumLogsQuotaSince(consumeLogs, todaySec), locale),
      },
      {
        label: t('Last 7 days'),
        value: formatPoolQuota(
          sumLogsQuotaSince(consumeLogs, nowSec - 7 * 86400),
          locale
        ),
      },
      {
        label: t('Last 30 days'),
        value: formatPoolQuota(
          sumLogsQuotaSince(consumeLogs, nowSec - 30 * 86400),
          locale
        ),
      },
    ]
  }, [consumeLogs, isNovelAI, locale, t])

  const oldestSec = props.logs.at(-1)?.created_at ?? 0

  let novelAIRecentContent = (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t('Time')}</TableHead>
          {usePoolRecentCalls && <TableHead>{t('User')}</TableHead>}
          <TableHead>{t('Model')}</TableHead>
          <TableHead>{t('Size')}</TableHead>
          <TableHead className='text-right'>{t('Images')}</TableHead>
          <TableHead className='text-right'>{t('Latency')}</TableHead>
          <TableHead className='text-right'>{t('Source')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {usePoolRecentCalls
          ? (recentCalls ?? []).map((item) => {
              const isContributed = item.billing_source === 'contributed_pool'
              return (
                <TableRow key={item.id}>
                  <TableCell className='text-muted-foreground font-mono text-xs whitespace-nowrap'>
                    {formatPoolDateTime(item.created_at)}
                  </TableCell>
                  <TableCell className='text-xs font-medium whitespace-nowrap'>
                    {item.user_name || '—'}
                  </TableCell>
                  <TableCell className='font-mono text-xs whitespace-nowrap'>
                    {item.model_name || '—'}
                  </TableCell>
                  <TableCell className='font-mono text-xs whitespace-nowrap'>
                    {item.image_size || '—'}
                  </TableCell>
                  <TableCell className='text-right tabular-nums'>
                    {t('{{count}} img', {
                      count: formatPoolCount(item.image_count, locale),
                    })}
                  </TableCell>
                  <TableCell className='text-right tabular-nums'>
                    {`${item.use_time ?? 0} s`}
                  </TableCell>
                  <TableCell className='text-right'>
                    <StatusBadge
                      label={isContributed ? t('Shared pool') : t('Official')}
                      variant={isContributed ? 'info' : 'neutral'}
                      copyable={false}
                    />
                  </TableCell>
                </TableRow>
              )
            })
          : consumeLogs.slice(0, 50).map((item, idx) => {
              const meta = parseNovelAILogMeta(item)
              const isContributed = meta.billingSource === 'contributed_pool'
              return (
                <TableRow key={item.id ?? `${item.created_at}-${idx}`}>
                  <TableCell className='text-muted-foreground font-mono text-xs whitespace-nowrap'>
                    {formatPoolDateTime(item.created_at)}
                  </TableCell>
                  <TableCell className='font-mono text-xs whitespace-nowrap'>
                    {item.model_name || '—'}
                  </TableCell>
                  <TableCell className='font-mono text-xs whitespace-nowrap'>
                    {meta.imageSize}
                  </TableCell>
                  <TableCell className='text-right tabular-nums'>
                    {t('{{count}} img', {
                      count: formatPoolCount(meta.imageCount, locale),
                    })}
                  </TableCell>
                  <TableCell className='text-right tabular-nums'>
                    {`${item.use_time ?? 0} s`}
                  </TableCell>
                  <TableCell className='text-right'>
                    <StatusBadge
                      label={isContributed ? t('Shared pool') : t('Official')}
                      variant={isContributed ? 'info' : 'neutral'}
                      copyable={false}
                    />
                  </TableCell>
                </TableRow>
              )
            })}
      </TableBody>
    </Table>
  )
  if (usePoolRecentCalls && recentLoading && recentCalls === null) {
    novelAIRecentContent = (
      <LoadingState inline size='sm' message={t('Loading...')} />
    )
  } else if (usePoolRecentCalls && recentError && recentCalls === null) {
    novelAIRecentContent = (
      <ErrorState
        title={t('Failed to load recent calls.')}
        onRetry={() => setRecentReloadNonce((n) => n + 1)}
      />
    )
  } else if (usePoolRecentCalls && recentCalls && recentCalls.length === 0) {
    novelAIRecentContent = (
      <EmptyState
        bordered
        className='min-h-[180px]'
        title={t('No call logs yet')}
      />
    )
  }

  return (
    <section className='space-y-4'>
      <Tabs
        value={tab}
        onValueChange={(value) =>
          setTab(value === 'recent' ? 'recent' : 'model')
        }
      >
        <div className='flex flex-wrap items-center justify-between gap-4'>
          <div className='flex flex-wrap items-baseline gap-6 text-sm'>
            {periodStats.map((stat) => (
              <div key={stat.label} className='flex items-baseline gap-1.5'>
                <span className='text-muted-foreground text-xs'>
                  {stat.label}
                </span>
                <span className='font-semibold tabular-nums'>{stat.value}</span>
              </div>
            ))}
          </div>

          <TabsList variant='line'>
            <TabsTrigger value='model'>{t('By model')}</TabsTrigger>
            <TabsTrigger value='recent'>{t('Recent calls (50)')}</TabsTrigger>
          </TabsList>
        </div>

        {consumeLogs.length === 0 ? (
          <EmptyState
            bordered
            className='min-h-[180px]'
            title={t('No call logs yet')}
          />
        ) : (
          <>
            <TabsContent value='model' className='space-y-2'>
              <div className='overflow-x-auto'>
                {isNovelAI ? (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t('Model')}</TableHead>
                        <TableHead className='text-right'>{t('Calls')}</TableHead>
                        <TableHead className='text-right'>{t('Images')}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {novelAIModelRows.map((row) => (
                        <TableRow key={row.model}>
                          <TableCell className='font-mono text-xs'>
                            {row.model}
                          </TableCell>
                          <TableCell className='text-right tabular-nums'>
                            {formatPoolCount(row.calls, locale)}
                          </TableCell>
                          <TableCell className='text-right'>
                            <div className='inline-flex items-center gap-2.5'>
                              <Progress value={row.percent} className='w-14' />
                              <span className='font-mono text-xs tabular-nums'>
                                {t('{{count}} img', {
                                  count: formatPoolCount(row.images, locale),
                                })}
                              </span>
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t('Model')}</TableHead>
                        <TableHead className='text-right'>{t('Calls')}</TableHead>
                        <TableHead className='text-right'>
                          {t('Input Tokens')}
                        </TableHead>
                        <TableHead className='text-right'>
                          {t('Output Tokens')}
                        </TableHead>
                        <TableHead className='text-right'>{t('Cost')}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {modelRows.map((row) => (
                        <TableRow key={row.model}>
                          <TableCell className='font-mono text-xs'>
                            {row.model}
                          </TableCell>
                          <TableCell className='text-right tabular-nums'>
                            {formatPoolCount(row.calls, locale)}
                          </TableCell>
                          <TableCell className='text-right tabular-nums'>
                            {formatPoolCount(row.inputTokens, locale)}
                          </TableCell>
                          <TableCell className='text-right tabular-nums'>
                            {formatPoolCount(row.outputTokens, locale)}
                          </TableCell>
                          <TableCell className='text-right'>
                            <div className='inline-flex items-center gap-2.5'>
                              <Progress value={row.percent} className='w-14' />
                              <span className='font-mono text-xs tabular-nums'>
                                {formatPoolQuota(row.quota, locale)}
                              </span>
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </div>
              <p className='text-muted-foreground text-xs'>
                {t('Aggregated from the latest {{value}} records', {
                  value: formatPoolCount(props.logs.length, locale),
                })}
                {oldestSec > 0
                  ? ` (${t('earliest {{time}}', { time: formatPoolDateTime(oldestSec) })})`
                  : ''}
                .
              </p>
            </TabsContent>

            <TabsContent value='recent' className='space-y-2'>
              <div className='overflow-x-auto'>
                {isNovelAI ? (
                  novelAIRecentContent
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t('Time')}</TableHead>
                        <TableHead>{t('Model')}</TableHead>
                        <TableHead className='text-right'>{t('Input')}</TableHead>
                        <TableHead className='text-right'>
                          {t('Output')}
                        </TableHead>
                        <TableHead className='text-right'>
                          {t('Latency')}
                        </TableHead>
                        <TableHead className='text-right'>{t('Cost')}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {consumeLogs.slice(0, 50).map((item, idx) => (
                        <TableRow key={item.id ?? `${item.created_at}-${idx}`}>
                          <TableCell className='text-muted-foreground font-mono text-xs whitespace-nowrap'>
                            {formatPoolDateTime(item.created_at)}
                          </TableCell>
                          <TableCell className='font-mono text-xs whitespace-nowrap'>
                            {item.model_name || '—'}
                          </TableCell>
                          <TableCell className='text-right tabular-nums'>
                            {formatPoolCount(item.prompt_tokens, locale)}
                          </TableCell>
                          <TableCell className='text-right tabular-nums'>
                            {formatPoolCount(item.completion_tokens, locale)}
                          </TableCell>
                          <TableCell className='text-right tabular-nums'>
                            {`${item.use_time ?? 0} s`}
                          </TableCell>
                          <TableCell className='text-right font-mono text-xs tabular-nums'>
                            {formatPoolQuota(item.quota, locale)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </div>
              <p className='text-muted-foreground text-xs'>
                {usePoolRecentCalls
                  ? t('Showing the latest 50 calls across the public pool.')
                  : t('Showing the latest 50 consumption records.')}
              </p>
            </TabsContent>
          </>
        )}
      </Tabs>
    </section>
  )
}
