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
import { z } from 'zod'

// ============================================================================
// API Key Schema & Types
// ============================================================================

export const apiKeySchema = z.object({
  id: z.number(),
  name: z.string(),
  key: z.string(),
  key_kind: z.enum(['llm', 'novelai']).optional().default('llm'),
  key_prefix: z.string().optional().default('sk-'),
  status: z.number(), // 1: enabled, 2: disabled, 3: expired, 4: exhausted
  remain_quota: z.number(),
  used_quota: z.number(),
  unlimited_quota: z.boolean(),
  expired_time: z.number(), // -1 for never expires
  created_time: z.number(),
  accessed_time: z.number(),
  group: z.string().nullish().default(''),
  auto_groups: z.array(z.string()).nullish().default(null),
  cross_group_retry: z
    .preprocess((v) => {
      if (v === 1) return true
      if (v === 0) return false
      return v
    }, z.boolean())
    .optional()
    .default(false),
  model_limits_enabled: z.boolean(),
  model_limits: z.string().nullish().default(''),
  allow_ips: z.string().nullish().default(''),
  allow_user_quota_query: z.boolean().optional().default(false),
  is_public_pool: z.boolean().optional(),
  public_pool_type: z.string().optional(),
  pool_quota_percent: z.number().optional(),
  pool_used_quota: z.number().optional(),
  pool_budget_quota: z.number().optional(),
  pool_available_quota: z.number().optional(),
  pool_reserved_quota: z.number().optional(),
  pool_parent_id: z.number().optional(),
  pool_flagged_at: z.number().optional(),
  daily_cap_quota: z.number().optional(),
  hourly_cap_quota: z.number().optional(),
  daily_cap_count: z.number().optional(),
  daily_cap_images: z.number().optional(),
  novelai_pool_policy: z.string().optional(),
})

export type ApiKey = z.infer<typeof apiKeySchema>

// ============================================================================
// API Request/Response Types
// ============================================================================

export interface ApiResponse<T = unknown> {
  success: boolean
  message?: string
  data?: T
}

export interface GetApiKeysParams {
  p?: number
  size?: number
  kind?: 'llm' | 'novelai'
}

export interface GetApiKeysResponse {
  success: boolean
  message?: string
  data?: {
    items: ApiKey[]
    total: number
    page: number
    page_size: number
  }
}

export interface SearchApiKeysParams {
  keyword?: string
  token?: string
  p?: number
  size?: number
  kind?: 'llm' | 'novelai'
}

export type TokenKeyKind = 'llm' | 'novelai'

export interface NovelAIUpstreamSubscriptionItem {
  channel_id: number
  channel_name: string
  group: string
  key_index: number
  enabled_key_count: number
  tier: number | null
  active: boolean | null
  fixed_training_steps_left: number | null
  purchased_training_steps: number | null
  opus_percent: number | null
  usage_percent: number | null
  purchased_usage_percent: number | null
  is_negative: boolean | null
  error: string
}

export interface ApiKeyFormData {
  key_kind?: TokenKeyKind
  name: string
  remain_quota: number
  expired_time: number
  unlimited_quota: boolean
  model_limits_enabled: boolean
  model_limits: string
  allow_ips: string
  allow_user_quota_query: boolean
  is_public_pool: boolean
  public_pool_type?: 'llm' | 'novelai'
  pool_quota_percent?: number
  daily_cap_quota?: number
  hourly_cap_quota?: number
  daily_cap_count?: number
  daily_cap_images?: number
  novelai_pool_policy?: Record<string, unknown>
  group: string
  auto_groups: string[]
  cross_group_retry: boolean
}

export interface TokenAutoGroupsConfig {
  groups: string[]
  max_count: number
}

// ============================================================================
// Dialog Types
// ============================================================================

export type ApiKeysDialogType =
  | 'create'
  | 'update'
  | 'delete'
  | 'batch-delete'
  | 'cc-switch'
