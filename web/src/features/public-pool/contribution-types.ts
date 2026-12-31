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

export type ContributionRoutingMode =
  | 'contributed_first'
  | 'official_first'
  | 'contributed_only'
  | 'disabled'

export type ContributionDisplayStatus =
  | 'idle'
  | 'busy'
  | 'paused'
  | 'daily_capped'
  | 'reserve_reached'
  | 'pending_reconcile'
  | 'cooldown'
  | 'exhausted'
  | 'invalid'
  | 'revoked'

export interface SharedPoolContributorItem {
  id: number
  display_name: string
  avatar_url: string
  display_status: ContributionDisplayStatus
  note: string
  allow_usage_quota: boolean
  share_all_usage: boolean
  allocated_usage_percent: number
  used_usage_percent: number
  available_usage_percent: number
  allow_anlas: boolean
  allocated_anlas: number
  used_anlas: number
  available_anlas: number
  allow_v5: boolean
  allow_img2img: boolean
  allow_references: boolean
  allow_upscale: boolean
  allow_encode_vibe: boolean
  max_pixels: number
  max_steps: number
  max_samples: number
  served_requests: number
  served_images: number
  is_owner: boolean
  capabilities: string[]
}

export interface AnonymousBucketSummary {
  key_count: number
  available_usage_percent: number
  available_anlas: number
  served_requests: number
  served_images: number
}

export interface OfficialPoolSummary {
  online_keys: number
  note?: string
  allow_usage_quota?: boolean
  allow_anlas?: boolean
  available_usage_percent: number
  available_anlas: number
  max_pixels?: number
  max_steps?: number
  max_samples?: number
  has_opus: boolean
  capabilities: string[]
  updated_at: number
}

export interface NovelAIPoolRecentCall {
  id: number
  created_at: number
  user_name: string
  model_name: string
  image_size: string
  image_count: number
  use_time: number
  billing_source: string
}

export interface SharedPoolSummary {
  master_key_configured: boolean
  routing_mode: ContributionRoutingMode
  turnstile_enabled: boolean
  turnstile_site_key: string
  max_per_user: number
  online_keys: number
  idle_keys: number
  busy_keys: number
  daily_capped_keys: number
  pending_reconcile_keys: number
  exhausted_keys: number
  invalid_keys: number
  paused_keys: number
  total_available_usage_percent: number
  total_available_anlas: number
  total_served_requests: number
  total_served_images: number
  queued_count?: number
  active_slots?: number
  official_pool?: OfficialPoolSummary | null
  contributors: SharedPoolContributorItem[]
  anonymous_bucket?: AnonymousBucketSummary | null
}

export interface MyContributionItem {
  id: number
  key_hint: string
  status: string
  display_status: ContributionDisplayStatus
  show_in_list: boolean
  note: string
  allow_usage_quota: boolean
  share_all_usage: boolean
  allocated_usage_percent: number
  used_usage_percent: number
  reserve_usage_percent: number
  allow_anlas: boolean
  allow_purchased_anlas: boolean
  allocated_anlas: number
  used_anlas: number
  reserve_anlas: number
  daily_usage_percent_cap: number
  daily_usage_percent_used: number
  daily_anlas_cap: number
  daily_anlas_used: number
  daily_image_cap: number
  daily_image_used: number
  daily_request_cap: number
  daily_request_used: number
  allow_v5: boolean
  allow_img2img: boolean
  allow_references: boolean
  allow_upscale: boolean
  allow_encode_vibe: boolean
  max_pixels: number
  max_steps: number
  max_samples: number
  upstream_tier: number | null
  upstream_active: boolean | null
  upstream_fixed_anlas: number | null
  upstream_purchased_anlas: number | null
  upstream_usage_percent: number | null
  upstream_purchased_percent: number | null
  upstream_is_negative: boolean | null
  pending_reconcile: boolean
  last_synced_at: number
  last_error_code: string
  served_requests: number
  served_images: number
}

export interface ContributionPolicyInput {
  show_in_list?: boolean
  note?: string
  status?: 'active' | 'paused'
  allow_usage_quota?: boolean
  share_all_usage?: boolean
  allocated_usage_percent?: number
  reserve_usage_percent?: number
  allow_anlas?: boolean
  allow_purchased_anlas?: boolean
  allocated_anlas?: number
  reserve_anlas?: number
  daily_usage_percent_cap?: number
  daily_anlas_cap?: number
  daily_image_cap?: number
  daily_request_cap?: number
  allow_v5?: boolean
  allow_img2img?: boolean
  allow_references?: boolean
  allow_upscale?: boolean
  allow_encode_vibe?: boolean
  max_pixels?: number
  max_steps?: number
  max_samples?: number
}

export interface ContributionCreateInput extends ContributionPolicyInput {
  api_key: string
}
