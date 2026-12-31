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

import {
  getDefaultOfficialNovelAIPolicyValues,
  getNovelAIPolicySchema,
} from '@/features/public-pool/lib/contribution-schema'
import { parseQuotaFromDollars, quotaUnitsToDollars } from '@/lib/format'

import { DEFAULT_GROUP } from '../constants'
import type { ApiKey, ApiKeyFormData, TokenKeyKind } from '../types'

// ============================================================================
// Form Schema
// ============================================================================

export function getApiKeyFormSchema(t: TFunction, maxAutoGroups = 5) {
  const autoGroupLimit =
    Number.isInteger(maxAutoGroups) && maxAutoGroups > 0 ? maxAutoGroups : 5

  return z
    .object({
      key_kind: z.enum(['llm', 'novelai']),
      name: z.string().min(1, t('Please enter a name')),
      remain_quota_dollars: z.number().optional(),
      expired_time: z.date().nullable(),
      unlimited_quota: z.boolean(),
      model_limits: z.array(z.string()),
      allow_ips: z.string().optional(),
      allow_user_quota_query: z.boolean(),
      is_public_pool: z.boolean(),
      public_pool_type: z.enum(['llm', 'novelai']),
      pool_quota_percent: z.number().int().min(0).max(100).optional(),
      pool_daily_cap_dollars: z.number().optional(),
      pool_hourly_cap_dollars: z.number().optional(),
      pool_daily_cap_count: z.number().int().min(0).optional(),
      pool_daily_cap_images: z.number().int().min(0).optional(),
      novelai_pool_policy: getNovelAIPolicySchema(t),
      group: z.string().optional(),
      auto_groups_mode: z.enum(['inherit', 'custom']),
      auto_groups: z.array(z.string()),
      cross_group_retry: z.boolean().optional(),
      tokenCount: z.number().min(1).optional(),
    })
    .superRefine((data, ctx) => {
      if (data.group === 'auto') {
        if (
          data.auto_groups_mode === 'custom' &&
          data.auto_groups.length === 0
        ) {
          ctx.addIssue({
            code: 'custom',
            path: ['auto_groups'],
            message: t(
              'Select at least one Auto group or restore global Auto.'
            ),
          })
        }

        if (data.auto_groups.length > autoGroupLimit) {
          ctx.addIssue({
            code: 'custom',
            path: ['auto_groups'],
            message: t('Select at most {{max}} Auto groups', {
              max: autoGroupLimit,
            }),
          })
        }

        if (new Set(data.auto_groups).size !== data.auto_groups.length) {
          ctx.addIssue({
            code: 'custom',
            path: ['auto_groups'],
            message: t('Auto groups must not contain duplicates'),
          })
        }
      }

      if (data.unlimited_quota || data.key_kind === 'novelai') {
        return
      }

      if (
        data.remain_quota_dollars === undefined ||
        data.remain_quota_dollars < 0
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['remain_quota_dollars'],
          message: t('Quota must be zero or greater'),
        })
      }
    })
}

export type ApiKeyFormValues = z.infer<ReturnType<typeof getApiKeyFormSchema>>

// ============================================================================
// Form Defaults
// ============================================================================

export const API_KEY_FORM_DEFAULT_VALUES: ApiKeyFormValues = {
  key_kind: 'llm',
  name: '',
  remain_quota_dollars: 10,
  expired_time: null,
  unlimited_quota: true,
  model_limits: [],
  allow_ips: '',
  allow_user_quota_query: true,
  is_public_pool: false,
  public_pool_type: 'llm',
  pool_quota_percent: 0,
  novelai_pool_policy: getDefaultOfficialNovelAIPolicyValues(),
  group: DEFAULT_GROUP,
  auto_groups_mode: 'inherit',
  auto_groups: [],
  cross_group_retry: true,
  tokenCount: 1,
}

export function getApiKeyFormDefaultValues(
  defaultUseAutoGroup: boolean,
  keyKind: TokenKeyKind = 'llm'
): ApiKeyFormValues {
  if (keyKind === 'novelai') {
    return {
      ...API_KEY_FORM_DEFAULT_VALUES,
      key_kind: 'novelai',
      group: 'novelai',
      public_pool_type: 'novelai',
      auto_groups_mode: 'inherit',
      auto_groups: [],
      cross_group_retry: false,
    }
  }
  return {
    ...API_KEY_FORM_DEFAULT_VALUES,
    key_kind: 'llm',
    group: defaultUseAutoGroup ? 'auto' : DEFAULT_GROUP,
    public_pool_type: 'llm',
    auto_groups_mode: 'inherit',
    auto_groups: [],
    cross_group_retry: defaultUseAutoGroup,
  }
}

// ============================================================================
// Form Data Transformation
// ============================================================================

/**
 * Transform form data to API payload
 */
export function transformFormDataToPayload(
  data: ApiKeyFormValues
): ApiKeyFormData {
  const isNovelAI = data.key_kind === 'novelai'
  let poolQuotaPercent = data.pool_quota_percent ?? 0
  if (isNovelAI) {
    poolQuotaPercent = data.novelai_pool_policy.share_all_usage
      ? 100
      : Math.round(data.novelai_pool_policy.allocated_usage_percent)
  }
  return {
    key_kind: data.key_kind,
    name: data.name,
    remain_quota:
      isNovelAI || data.unlimited_quota
        ? 0
        : parseQuotaFromDollars(data.remain_quota_dollars || 0),
    expired_time: data.expired_time
      ? Math.floor(data.expired_time.getTime() / 1000)
      : -1,
    unlimited_quota: isNovelAI ? true : data.unlimited_quota,
    model_limits_enabled: data.model_limits.length > 0,
    model_limits: data.model_limits.join(','),
    allow_ips: data.allow_ips || '',
    allow_user_quota_query: isNovelAI ? false : data.allow_user_quota_query,
    is_public_pool: data.is_public_pool,
    // 仅公益密钥携带类型、划拨比例与访客限额；NovelAI 彻底不携带美元配额字段。
    ...(data.is_public_pool
      ? {
          public_pool_type: isNovelAI ? 'novelai' : 'llm',
          pool_quota_percent: poolQuotaPercent,
          daily_cap_quota: isNovelAI
            ? 0
            : parseQuotaFromDollars(data.pool_daily_cap_dollars || 0),
          hourly_cap_quota: isNovelAI
            ? 0
            : parseQuotaFromDollars(data.pool_hourly_cap_dollars || 0),
          daily_cap_count: data.pool_daily_cap_count || 0,
          daily_cap_images: data.pool_daily_cap_images || 0,
          ...(isNovelAI
            ? {
                novelai_pool_policy: {
                  ...data.novelai_pool_policy,
                  note: data.novelai_pool_policy.note.trim(),
                  allow_v5: data.novelai_pool_policy.allow_usage_quota
                    ? data.novelai_pool_policy.allow_v5
                    : false,
                  allow_purchased_anlas: data.novelai_pool_policy.allow_anlas
                    ? data.novelai_pool_policy.allow_purchased_anlas
                    : false,
                  allocated_anlas: data.novelai_pool_policy.allow_anlas
                    ? data.novelai_pool_policy.allocated_anlas
                    : 0,
                  allow_img2img: data.novelai_pool_policy.allow_anlas
                    ? data.novelai_pool_policy.allow_img2img
                    : false,
                  allow_references: data.novelai_pool_policy.allow_anlas
                    ? data.novelai_pool_policy.allow_references
                    : false,
                  allow_upscale: data.novelai_pool_policy.allow_anlas
                    ? data.novelai_pool_policy.allow_upscale
                    : false,
                  allow_encode_vibe: data.novelai_pool_policy.allow_anlas
                    ? data.novelai_pool_policy.allow_encode_vibe
                    : false,
                  max_steps: data.novelai_pool_policy.allow_anlas
                    ? data.novelai_pool_policy.max_steps
                    : Math.min(data.novelai_pool_policy.max_steps, 28),
                  max_samples: data.novelai_pool_policy.allow_anlas
                    ? data.novelai_pool_policy.max_samples
                    : 1,
                },
              }
            : {}),
        }
      : {}),
    group: isNovelAI ? 'novelai' : data.group || '',
    auto_groups:
      !isNovelAI && data.group === 'auto' && data.auto_groups_mode === 'custom'
        ? data.auto_groups
        : [],
    cross_group_retry:
      !isNovelAI && data.group === 'auto' ? !!data.cross_group_retry : false,
  }
}

/**
 * Transform API key data to form defaults
 */
export function transformApiKeyToFormDefaults(
  apiKey: ApiKey,
  availableAutoGroups: string[] = [],
  maxAutoGroups = 5
): ApiKeyFormValues {
  const keyKind: TokenKeyKind =
    apiKey.key_kind === 'novelai' ? 'novelai' : 'llm'
  const isNovelAI = keyKind === 'novelai'
  const availableSet = new Set(availableAutoGroups)
  const storedAutoGroups = isNovelAI ? [] : (apiKey.auto_groups ?? [])
  const autoGroups = storedAutoGroups
    .filter((group) => availableSet.has(group))
    .slice(0, Math.max(0, maxAutoGroups))
  const autoGroupsMode = storedAutoGroups.length > 0 ? 'custom' : 'inherit'

  return {
    key_kind: keyKind,
    name: apiKey.name,
    remain_quota_dollars:
      isNovelAI || apiKey.unlimited_quota
        ? 0
        : quotaUnitsToDollars(apiKey.remain_quota),
    expired_time:
      apiKey.expired_time > 0 ? new Date(apiKey.expired_time * 1000) : null,
    unlimited_quota: isNovelAI ? true : apiKey.unlimited_quota,
    model_limits: apiKey.model_limits
      ? apiKey.model_limits.split(',').filter(Boolean)
      : [],
    allow_ips: apiKey.allow_ips || '',
    allow_user_quota_query: isNovelAI ? false : !!apiKey.allow_user_quota_query,
    is_public_pool: !!apiKey.is_public_pool,
    public_pool_type: isNovelAI ? 'novelai' : 'llm',
    pool_quota_percent: apiKey.pool_quota_percent ?? 0,
    pool_daily_cap_dollars:
      !isNovelAI && apiKey.daily_cap_quota
        ? quotaUnitsToDollars(apiKey.daily_cap_quota)
        : undefined,
    pool_hourly_cap_dollars:
      !isNovelAI && apiKey.hourly_cap_quota
        ? quotaUnitsToDollars(apiKey.hourly_cap_quota)
        : undefined,
    pool_daily_cap_count: apiKey.daily_cap_count || undefined,
    pool_daily_cap_images: apiKey.daily_cap_images || undefined,
    novelai_pool_policy: getDefaultOfficialNovelAIPolicyValues(
      apiKey.novelai_pool_policy,
      apiKey.pool_quota_percent
    ),
    group: isNovelAI ? 'novelai' : apiKey.group || DEFAULT_GROUP,
    auto_groups_mode: autoGroupsMode,
    auto_groups: autoGroups,
    cross_group_retry: isNovelAI ? false : !!apiKey.cross_group_retry,
    tokenCount: 1,
  }
}
