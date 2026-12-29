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
  formatCurrencyFromUSD,
  formatQuotaWithCurrency,
} from '@/lib/currency'
import { formatNumber, formatTimestampToDate } from '@/lib/format'

import type { ModelLogAggregate, TokenLogItem } from '../types'

export function formatPoolQuota(
  quota: number | null | undefined,
  locale?: Intl.LocalesArgument
): string {
  return formatQuotaWithCurrency(quota, {
    digitsLarge: 4,
    digitsSmall: 6,
    abbreviate: false,
    locale,
  })
}

export function formatPoolCapUSD(
  amountUsd: number | null | undefined,
  locale?: Intl.LocalesArgument
): string {
  if (amountUsd == null || !Number.isFinite(amountUsd) || amountUsd <= 0) {
    return formatCurrencyFromUSD(10, {
      digitsLarge: 2,
      digitsSmall: 4,
      abbreviate: false,
      locale,
    })
  }
  return formatCurrencyFromUSD(amountUsd, {
    digitsLarge: 2,
    digitsSmall: 4,
    abbreviate: false,
    locale,
  })
}

export function formatPoolCount(
  value: number | null | undefined,
  locale?: Intl.LocalesArgument
): string {
  return formatNumber(value ?? 0, locale)
}

export function formatPoolDateTime(timestampSec: number): string {
  return formatTimestampToDate(timestampSec, 'seconds')
}

export function maskApiKey(key: string): string {
  if (key.length > 14) {
    return `${key.slice(0, 10)}••••••••••••${key.slice(-4)}`
  }
  return '••••••••••••'
}

export function formatCountdown(targetSec: number, nowMs = Date.now()): string {
  const remaining = Math.max(0, Math.floor(targetSec - nowMs / 1000))
  const pad = (n: number) => String(n).padStart(2, '0')
  const hours = Math.floor(remaining / 3600)
  const minutes = Math.floor((remaining % 3600) / 60)
  const seconds = remaining % 60
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`
}

export function filterConsumeLogs(logs: TokenLogItem[]): TokenLogItem[] {
  return logs.filter((item) => item.type === 2)
}

export function sumLogsQuotaSince(
  logs: TokenLogItem[],
  sinceSec: number
): number {
  let total = 0
  for (const item of logs) {
    if (item.created_at >= sinceSec) {
      total += item.quota ?? 0
    }
  }
  return total
}

export function aggregateLogsByModel(
  logs: TokenLogItem[]
): ModelLogAggregate[] {
  const map = new Map<
    string,
    { calls: number; inputTokens: number; outputTokens: number; quota: number }
  >()
  let totalQuota = 0

  for (const item of logs) {
    const model = item.model_name?.trim() || '—'
    const current = map.get(model) ?? {
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      quota: 0,
    }
    current.calls += 1
    current.inputTokens += item.prompt_tokens ?? 0
    current.outputTokens += item.completion_tokens ?? 0
    current.quota += item.quota ?? 0
    totalQuota += item.quota ?? 0
    map.set(model, current)
  }

  return [...map.entries()]
    .map(([model, agg]) => ({
      model,
      calls: agg.calls,
      inputTokens: agg.inputTokens,
      outputTokens: agg.outputTokens,
      quota: agg.quota,
      percent: totalQuota > 0 ? Math.round((agg.quota / totalQuota) * 100) : 0,
    }))
    .sort((a, b) => b.quota - a.quota)
}
