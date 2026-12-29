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
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/empty-state'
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

import {
  aggregateLogsByModel,
  filterConsumeLogs,
  formatPoolCount,
  formatPoolDateTime,
  formatPoolQuota,
  sumLogsQuotaSince,
} from '../lib/formatting'
import type { TokenLogItem } from '../types'

interface TokenLogsSectionProps {
  logs: TokenLogItem[]
}

export function TokenLogsSection(props: TokenLogsSectionProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [tab, setTab] = useState<'model' | 'recent'>('model')

  const consumeLogs = useMemo(
    () => filterConsumeLogs(props.logs),
    [props.logs]
  )
  const modelRows = useMemo(
    () => aggregateLogsByModel(consumeLogs),
    [consumeLogs]
  )

  const periodStats = useMemo(() => {
    const nowSec = Date.now() / 1000
    const startOfToday = new Date()
    startOfToday.setHours(0, 0, 0, 0)
    return [
      {
        label: t('Today'),
        value: formatPoolQuota(
          sumLogsQuotaSince(consumeLogs, startOfToday.getTime() / 1000),
          locale
        ),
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
  }, [consumeLogs, locale, t])

  const oldestSec = props.logs.at(-1)?.created_at ?? 0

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
              </div>
              <p className='text-muted-foreground text-xs'>
                {t('Showing the latest 50 consumption records.')}
              </p>
            </TabsContent>
          </>
        )}
      </Tabs>
    </section>
  )
}
