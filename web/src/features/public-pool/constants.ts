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
import type { PublicPoolType } from './types'

export const PUBLIC_POOL_DISCORD_URL = 'https://discord.gg/VFvPH5Xfn'
export const PUBLIC_POOL_DISCORD_LABEL = 'discord.gg/VFvPH5Xfn'
export const PUBLIC_POOL_DISCORD_NAME = 'novelai画师串打野小团体'
export const SAVED_KEY_TTL_DAYS = 30
export const SAVED_KEY_TTL_MS = SAVED_KEY_TTL_DAYS * 86400 * 1000
export const LEGACY_LLM_STORAGE_KEY = 'moyan_public_key'

export function getSavedKeyStorageKey(poolType: PublicPoolType): string {
  return `moyan_public_key_${poolType}`
}

export const CLAIM_ERROR_KEYS: Record<string, string> = {
  disabled: 'Public key claiming is currently disabled.',
  no_pool: 'The public quota pool is exhausted. Please check back later.',
  invalid_type: 'Invalid public pool type.',
  rate_limited: 'Too many attempts. Please try again in 10 minutes.',
  state_invalid: 'Login session expired or link is invalid. Please try again.',
  denied: 'Discord authorization was canceled.',
  discord_error: 'Failed to communicate with Discord. Please try again later.',
  not_member:
    'Your Discord account is not in the required Discord server. Please join first.',
  account_too_new:
    'Your Discord account is too new (must be at least 7 days old).',
  joined_too_recent:
    'You joined the Discord server too recently. Please try again later.',
  banned: 'This Discord account has been banned from claiming keys.',
  ip_limit:
    'Too many keys have been claimed from this network today. Try again tomorrow.',
  busy: 'Too many claims in progress right now. Please try again later.',
  internal: 'Service encountered a temporary error. Please try again later.',
}
