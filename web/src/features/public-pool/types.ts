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
export type PublicPoolType = 'llm' | 'novelai'

export interface PublicKeyConfig {
  pool_type: PublicPoolType
  available: boolean
  reason?: string
  turnstile_enabled: boolean
  turnstile_site_key: string
  daily_cap_usd?: number
  daily_cap_count: number
  daily_cap_images: number
  pool_available_usd?: number
  shared_pool_online_keys?: number
}

export interface RedeemPublicKeyResponse {
  key: string
  pool_type: PublicPoolType
  discord_name: string
  existing: boolean
  daily_cap_usd?: number
  daily_cap_count: number
  daily_cap_images: number
}

export interface SavedKeyRecord {
  key: string
  name: string
  capUsd?: number
  capImages?: number
  capCount?: number
  expires?: number
  existing?: boolean
  fromSaved: boolean
  persisted: boolean
}

export interface PublicPoolUsageInfo {
  is_pool_child: boolean
  pool_type?: string
  daily_cap_quota?: number
  daily_used_quota?: number
  hourly_cap_quota?: number
  hourly_used_quota?: number
  reset_at: number
  pool_available: boolean
  daily_cap_count: number
  daily_used_count: number
  daily_cap_images: number
  daily_used_images: number
}

export interface TokenUsageData {
  object?: string
  name?: string
  total_granted?: number
  total_used?: number
  total_available?: number
  unlimited_quota?: boolean
  model_limits?: Record<string, boolean>
  model_limits_enabled?: boolean
  expires_at?: number
  public_pool?: PublicPoolUsageInfo
}

export interface TokenLogItem {
  id?: number
  type: number
  created_at: number
  model_name?: string
  prompt_tokens?: number
  completion_tokens?: number
  use_time?: number
  quota?: number
  other?: string | Record<string, unknown>
}

export interface EndpointExampleLine {
  key: string
  value: string
  highlight: boolean
}

export interface EndpointExample {
  label: string
  lines: EndpointExampleLine[]
  raw: string
}

export interface ModelLogAggregate {
  model: string
  calls: number
  inputTokens: number
  outputTokens: number
  quota: number
  percent: number
}
