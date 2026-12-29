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
import { describe, expect, it } from 'vitest'

import { toIntlLocale } from '@/i18n/languages'

import {
  aggregateLogsByModel,
  filterConsumeLogs,
  formatCountdown,
  formatPoolCount,
  maskApiKey,
} from '../lib/formatting'

describe('public pool formatting helpers', () => {
  it('masks long keys and hides short keys completely', () => {
    expect(maskApiKey('sk-1234567890abcdef')).toBe('sk-1234567••••••••••••cdef')
    expect(maskApiKey('short')).toBe('••••••••••••')
  })

  it('formats countdowns and clamps past targets to zero', () => {
    const nowMs = 1_000_000
    expect(formatCountdown(1000 + 3661, nowMs)).toBe('01:01:01')
    expect(formatCountdown(999, nowMs)).toBe('00:00:00')
  })

  it('filters consumption logs and aggregates by model sorted by quota', () => {
    const logs = [
      {
        type: 1,
        created_at: 10,
        model_name: 'topup',
        quota: 999999,
      },
      {
        type: 2,
        created_at: 20,
        model_name: 'model-b',
        prompt_tokens: 100,
        completion_tokens: 50,
        quota: 300,
      },
      {
        type: 2,
        created_at: 30,
        model_name: 'model-a',
        prompt_tokens: 200,
        completion_tokens: 80,
        quota: 500,
      },
      {
        type: 2,
        created_at: 40,
        model_name: 'model-a',
        prompt_tokens: 40,
        completion_tokens: 20,
        quota: 200,
      },
    ]

    const consume = filterConsumeLogs(logs)
    expect(consume).toHaveLength(3)

    const aggregated = aggregateLogsByModel(consume)
    expect(aggregated).toEqual([
      {
        model: 'model-a',
        calls: 2,
        inputTokens: 240,
        outputTokens: 100,
        quota: 700,
        percent: 70,
      },
      {
        model: 'model-b',
        calls: 1,
        inputTokens: 100,
        outputTokens: 50,
        quota: 300,
        percent: 30,
      },
    ])
  })

  it('formats numbers safely through toIntlLocale for zhCN, zhTW, and en', () => {
    expect(formatPoolCount(12345, toIntlLocale('zhCN'))).toBe('12,345')
    expect(formatPoolCount(12345, toIntlLocale('zhTW'))).toBe('12,345')
    expect(formatPoolCount(12345, toIntlLocale('en'))).toBe('12,345')
  })
})
