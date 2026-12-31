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
import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { toIntlLocale } from '@/i18n/languages'

import { formatPoolCapUSD, formatPoolCount } from '../lib/formatting'
import type { PublicKeyConfig, PublicPoolType } from '../types'

interface PoolHeaderProps {
  poolType: PublicPoolType
  config: PublicKeyConfig | null
}

export function PoolHeader(props: PoolHeaderProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const isNovelAI = props.poolType === 'novelai'

  const capDisplay = formatPoolCapUSD(props.config?.daily_cap_usd, locale)
  const capImages = props.config?.daily_cap_images ?? 0
  const capCount = props.config?.daily_cap_count ?? 0

  let statusVariant: 'secondary' | 'destructive' | 'outline' = 'outline'
  let statusText = t('Checking pool status')
  if (props.config) {
    if (props.config.available) {
      statusVariant = 'secondary'
      statusText = isNovelAI ? t('Image pool online') : t('Pool online')
    } else {
      statusVariant = 'destructive'
      statusText =
        props.config.reason === 'no_pool'
          ? t('Pool exhausted')
          : t('Claiming closed')
    }
  }

  let statusDotClass = 'bg-muted-foreground size-1.5 rounded-full'
  if (props.config?.available) {
    statusDotClass = 'bg-success size-1.5 rounded-full'
  } else if (props.config) {
    statusDotClass = 'bg-destructive size-1.5 rounded-full'
  }

  const terms = isNovelAI
    ? [
        {
          label: t('Daily images'),
          value:
            capImages > 0
              ? t('{{value}} images', {
                  value: formatPoolCount(capImages, locale),
                })
              : t('Unlimited'),
        },
        {
          label: t('Daily requests'),
          value:
            capCount > 0
              ? t('{{value}} requests', {
                  value: formatPoolCount(capCount, locale),
                })
              : t('Unlimited'),
        },
        { label: t('Concurrency'), value: t('1 job') },
        { label: t('Reset time'), value: '00:00 CST' },
      ]
    : [
        { label: t('Daily quota'), value: capDisplay },
        { label: t('Concurrency'), value: t('1 request') },
        { label: t('Reset time'), value: '00:00 CST' },
        { label: t('Verification'), value: 'Discord' },
      ]

  return (
    <div className='space-y-6'>
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <div className='flex items-center gap-2'>
          <Button
            size='sm'
            variant={isNovelAI ? 'outline' : 'default'}
            render={<Link to='/balance/llm' />}
          >
            {t('Public LLM')}
          </Button>
          <Button
            size='sm'
            variant={isNovelAI ? 'default' : 'outline'}
            render={<Link to='/novelai' />}
          >
            {t('NovelAI')}
          </Button>
        </div>

        <Badge variant={statusVariant} className='gap-1.5'>
          <span className={statusDotClass} aria-hidden='true' />
          {statusText}
        </Badge>
      </div>

      <div className='space-y-2.5'>
        <h1 className='text-3xl font-bold tracking-tight sm:text-4xl'>
          {isNovelAI ? t('NovelAI Public Image Pool') : t('LLM Public API Key')}
        </h1>
        <p className='text-muted-foreground max-w-xl text-sm leading-relaxed sm:text-base'>
          {isNovelAI
            ? t(
                'Native passthrough endpoints for image generation, streaming, upscaling, and subscription checks with independent daily image and quota caps.'
              )
            : t(
                'Claim a personal daily-capped API key with Discord, compatible with OpenAI and Claude protocols, and inspect balance, rate limits, and call logs.'
              )}
        </p>
      </div>

      <dl className='border-border grid grid-cols-2 gap-4 border-t pt-4 sm:grid-cols-4'>
        {terms.map((item) => (
          <div key={item.label}>
            <dt className='text-muted-foreground text-xs'>{item.label}</dt>
            <dd className='mt-0.5 text-sm font-semibold tabular-nums'>
              {item.value}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
