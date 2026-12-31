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
import type { TFunction } from 'i18next'
import { z } from 'zod'

import type { MyContributionItem } from '../contribution-types'

export const MAX_PIXEL_PRESETS = [
  { label: '832×1216 (Opus)', value: 832 * 1216 },
  { label: '1024×1024', value: 1024 * 1024 },
  { label: '1472×1472', value: 1472 * 1472 },
  { label: '2048×2048', value: 2048 * 2048 },
] as const

export function getNovelAIPolicySchema(t: TFunction) {
  return z
    .object({
      show_in_list: z.boolean(),
      note: z.string().max(120, t('Note must be at most 120 characters')),
      allow_usage_quota: z.boolean(),
      share_all_usage: z.boolean(),
      allocated_usage_percent: z.number().min(0).max(100),
      reserve_usage_percent: z.number().min(0).max(100),
      allow_anlas: z.boolean(),
      allow_purchased_anlas: z.boolean(),
      allocated_anlas: z.number().int().min(0).max(1_000_000),
      reserve_anlas: z.number().int().min(0).max(1_000_000),
      daily_usage_percent_cap: z.number().min(0).max(100),
      daily_anlas_cap: z.number().int().min(0).max(1_000_000),
      daily_image_cap: z.number().int().min(0).max(10_000),
      daily_request_cap: z.number().int().min(0).max(100_000),
      allow_v5: z.boolean(),
      allow_img2img: z.boolean(),
      allow_references: z.boolean(),
      allow_upscale: z.boolean(),
      allow_encode_vibe: z.boolean(),
      max_pixels: z
        .number()
        .int()
        .min(64 * 64)
        .max(2048 * 2048),
      max_steps: z.number().int().min(1).max(50),
      max_samples: z.number().int().min(1).max(4),
    })
    .superRefine((data, ctx) => {
      if (!data.allow_anlas && data.max_steps > 28) {
        ctx.addIssue({
          code: 'custom',
          path: ['max_steps'],
          message: t('Max steps cannot exceed 28 when Anlas is disabled.'),
        })
      }
      if (!data.allow_anlas && data.max_samples > 1) {
        ctx.addIssue({
          code: 'custom',
          path: ['max_samples'],
          message: t('Max samples must be 1 when Anlas is disabled.'),
        })
      }
    })
}

export type NovelAIPolicyFormValues = z.infer<
  ReturnType<typeof getNovelAIPolicySchema>
>

export function getDefaultOfficialNovelAIPolicyValues(
  rawJson?: string | null,
  legacySharePercent?: number
): NovelAIPolicyFormValues {
  const hasLegacySplit =
    typeof legacySharePercent === 'number' &&
    legacySharePercent > 0 &&
    legacySharePercent < 100
  const defaults: NovelAIPolicyFormValues = {
    show_in_list: true,
    note: '',
    allow_usage_quota: true,
    share_all_usage: !hasLegacySplit,
    allocated_usage_percent: hasLegacySplit ? legacySharePercent : 100,
    reserve_usage_percent: 0,
    allow_anlas: true,
    allow_purchased_anlas: true,
    allocated_anlas: 0,
    reserve_anlas: 0,
    daily_usage_percent_cap: 0,
    daily_anlas_cap: 0,
    daily_image_cap: 0,
    daily_request_cap: 0,
    allow_v5: true,
    allow_img2img: true,
    allow_references: true,
    allow_upscale: true,
    allow_encode_vibe: true,
    max_pixels: 832 * 1216,
    max_steps: 28,
    max_samples: 1,
  }
  if (!rawJson) return defaults
  try {
    const parsed = JSON.parse(rawJson) as Partial<NovelAIPolicyFormValues>
    if (!parsed || typeof parsed !== 'object') return defaults
    return {
      ...defaults,
      ...parsed,
      note: typeof parsed.note === 'string' ? parsed.note : defaults.note,
      max_pixels:
        typeof parsed.max_pixels === 'number' && parsed.max_pixels > 0
          ? parsed.max_pixels
          : defaults.max_pixels,
      max_steps:
        typeof parsed.max_steps === 'number' && parsed.max_steps > 0
          ? parsed.max_steps
          : defaults.max_steps,
      max_samples:
        typeof parsed.max_samples === 'number' && parsed.max_samples > 0
          ? parsed.max_samples
          : defaults.max_samples,
    }
  } catch {
    return defaults
  }
}

export function getContributionFormSchema(t: TFunction, mode: 'create' | 'edit') {
  return getNovelAIPolicySchema(t)
    .and(z.object({ api_key: z.string().optional() }))
    .superRefine((data, ctx) => {
      if (mode === 'create') {
        const trimmed = (data.api_key ?? '').trim()
        if (!trimmed) {
          ctx.addIssue({
            code: 'custom',
            path: ['api_key'],
            message: t('Please paste a NovelAI Persistent API Token (pst-...).'),
          })
          return
        }
        if (!/^pst-[\x21-\x7e]+$/.test(trimmed)) {
          ctx.addIssue({
            code: 'custom',
            path: ['api_key'],
            message: t(
              'Token must start with pst- and contain no spaces. Do not paste your password or short-lived JWT.'
            ),
          })
        }
      }
    })
}

export type ContributionFormValues = z.infer<
  ReturnType<typeof getContributionFormSchema>
>

export function getDefaultContributionValues(
  item?: MyContributionItem | null
): ContributionFormValues {
  if (!item) {
    return {
      api_key: '',
      show_in_list: true,
      note: '',
      allow_usage_quota: true,
      share_all_usage: true,
      allocated_usage_percent: 100,
      reserve_usage_percent: 10,
      allow_anlas: false,
      allow_purchased_anlas: false,
      allocated_anlas: 0,
      reserve_anlas: 0,
      daily_usage_percent_cap: 0,
      daily_anlas_cap: 0,
      daily_image_cap: 0,
      daily_request_cap: 0,
      allow_v5: true,
      allow_img2img: false,
      allow_references: false,
      allow_upscale: false,
      allow_encode_vibe: false,
      max_pixels: 832 * 1216,
      max_steps: 28,
      max_samples: 1,
    }
  }
  return {
    api_key: '',
    show_in_list: item.show_in_list,
    note: item.note ?? '',
    allow_usage_quota: item.allow_usage_quota,
    share_all_usage: item.share_all_usage,
    allocated_usage_percent: item.allocated_usage_percent,
    reserve_usage_percent: item.reserve_usage_percent,
    allow_anlas: item.allow_anlas,
    allow_purchased_anlas: item.allow_purchased_anlas,
    allocated_anlas: item.allocated_anlas,
    reserve_anlas: item.reserve_anlas,
    daily_usage_percent_cap: item.daily_usage_percent_cap,
    daily_anlas_cap: item.daily_anlas_cap,
    daily_image_cap: item.daily_image_cap,
    daily_request_cap: item.daily_request_cap,
    allow_v5: item.allow_v5,
    allow_img2img: item.allow_img2img,
    allow_references: item.allow_references,
    allow_upscale: item.allow_upscale,
    allow_encode_vibe: item.allow_encode_vibe,
    max_pixels: item.max_pixels,
    max_steps: item.max_steps,
    max_samples: item.max_samples,
  }
}
