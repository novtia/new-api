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

import { CopyButton } from '@/components/copy-button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'

import { buildEndpointExamples } from '../lib/endpoint-specs'
import type { PublicPoolType } from '../types'

interface EndpointGuideRailProps {
  poolType: PublicPoolType
}

export function EndpointGuideRail(props: EndpointGuideRailProps) {
  const { t } = useTranslation()
  const isNovelAI = props.poolType === 'novelai'
  const origin =
    typeof window !== 'undefined' && window.location.origin !== 'null'
      ? window.location.origin
      : 'https://moyan.ink'
  const baseUrl = isNovelAI ? origin : `${origin}/v1`

  const examples = useMemo(
    () => buildEndpointExamples(props.poolType, origin),
    [props.poolType, origin]
  )
  const [selectedLabel, setSelectedLabel] = useState(examples[0]?.label ?? '')

  const activeTab = examples.some((item) => item.label === selectedLabel)
    ? selectedLabel
    : (examples[0]?.label ?? '')

  const railRows = isNovelAI
    ? [
        { k: t('Standard response'), v: 'application/x-zip-compressed' },
        { k: t('Stream response'), v: 'text/event-stream' },
        { k: t('Primary model'), v: 'nai-diffusion-5-full' },
        { k: t('Common sizes'), v: '832×1216 · 1024×1024 · 1216×832' },
        { k: t('Concurrency limit'), v: '1 job / key' },
      ]
    : [
        { k: t('Auth header'), v: 'Authorization: Bearer' },
        { k: t('Streaming'), v: t('SSE supported') },
        { k: t('Hourly limit'), v: t('40% of daily cap') },
        { k: t('Concurrency limit'), v: '1 req / key' },
        { k: t('Reset timezone'), v: 'Asia/Shanghai' },
      ]

  return (
    <Card data-card-hover='false' className='h-fit'>
      <CardHeader className='border-border flex flex-row items-baseline justify-between border-b pb-3'>
        <CardTitle className='flex items-baseline gap-2 text-sm font-semibold'>
          <span className='text-muted-foreground font-mono text-xs font-medium'>
            02
          </span>
          {t('Integration Guide')}
        </CardTitle>
        <span className='text-muted-foreground font-mono text-xs'>
          {isNovelAI ? 'NovelAI Native' : 'OpenAI · Claude'}
        </span>
      </CardHeader>

      <CardContent className='space-y-5 pt-4'>
        <div className='border-border flex items-center justify-between gap-2 border-b pb-3'>
          <div className='min-w-0'>
            <div className='text-muted-foreground font-mono text-[11px] uppercase tracking-wider'>
              Base URL
            </div>
            <div className='truncate font-mono text-sm font-semibold'>
              {baseUrl}
            </div>
          </div>
          <CopyButton
            value={baseUrl}
            tooltip={t('Copy Base URL')}
            aria-label={t('Copy Base URL')}
          />
        </div>

        <Tabs value={activeTab} onValueChange={setSelectedLabel}>
          <TabsList
            variant='line'
            className='border-border w-full flex-wrap justify-start gap-x-3 border-b pb-1'
          >
            {examples.map((item) => (
              <TabsTrigger key={item.label} value={item.label} className='flex-none px-1 text-xs'>
                {item.label}
              </TabsTrigger>
            ))}
          </TabsList>

          {examples.map((item) => (
            <TabsContent key={item.label} value={item.label} className='mt-3'>
              <div className='bg-muted/50 border-border relative rounded-md border p-3.5 pr-12'>
                <CopyButton
                  value={item.raw}
                  size='icon'
                  className='absolute top-2 right-2 size-7'
                  iconClassName='size-3.5'
                  tooltip={t('Copy example')}
                  aria-label={t('Copy example')}
                />
                <pre className='overflow-x-auto font-mono text-xs leading-relaxed break-all whitespace-pre-wrap'>
                  {item.lines.map((line) => (
                    <span
                      key={`${item.label}-${line.key}-${line.value}`}
                      className='block'
                    >
                      <span
                        className={
                          line.highlight
                            ? 'text-primary font-semibold'
                            : 'text-muted-foreground'
                        }
                      >
                        {line.key}
                      </span>
                      <span>{line.value}</span>
                    </span>
                  ))}
                </pre>
              </div>
            </TabsContent>
          ))}
        </Tabs>

        <div className='space-y-1'>
          <div className='text-muted-foreground border-border border-b pb-1.5 font-mono text-[11px] uppercase tracking-wider'>
            {isNovelAI ? t('Models & Responses') : t('Quota & Protocol')}
          </div>
          {railRows.map((row) => (
            <div
              key={row.k}
              className='border-border flex items-baseline justify-between gap-4 border-b py-2 text-xs last:border-b-0'
            >
              <span className='text-muted-foreground shrink-0'>{row.k}</span>
              <span className='text-right font-mono font-medium break-all'>
                {row.v}
              </span>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  )
}
