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
  getSavedKeyStorageKey,
  LEGACY_LLM_STORAGE_KEY,
  SAVED_KEY_TTL_MS,
} from '../constants'
import type { PublicPoolType, SavedKeyRecord } from '../types'

interface StoredKeyPayload {
  key?: unknown
  name?: unknown
  cap?: unknown
  expires?: unknown
}

export function loadSavedPoolKey(
  poolType: PublicPoolType
): SavedKeyRecord | null {
  if (typeof window === 'undefined') return null
  const storageKey = getSavedKeyStorageKey(poolType)
  try {
    let raw = window.localStorage.getItem(storageKey)
    if (!raw && poolType === 'llm') {
      raw = window.localStorage.getItem(LEGACY_LLM_STORAGE_KEY)
    }
    if (!raw) return null

    const parsed = JSON.parse(raw) as StoredKeyPayload | null
    if (
      parsed &&
      typeof parsed.key === 'string' &&
      parsed.key.length > 0 &&
      typeof parsed.expires === 'number' &&
      parsed.expires > Date.now()
    ) {
      return {
        key: parsed.key,
        name: typeof parsed.name === 'string' ? parsed.name : '',
        capUsd: typeof parsed.cap === 'number' ? parsed.cap : 0,
        expires: parsed.expires,
        fromSaved: true,
        persisted: true,
      }
    }

    clearSavedPoolKey(poolType)
    return null
  } catch {
    clearSavedPoolKey(poolType)
    return null
  }
}

export function savePoolKey(
  poolType: PublicPoolType,
  record: Pick<SavedKeyRecord, 'key' | 'name' | 'capUsd'>
): number {
  const expires = Date.now() + SAVED_KEY_TTL_MS
  if (typeof window === 'undefined') return expires
  try {
    window.localStorage.setItem(
      getSavedKeyStorageKey(poolType),
      JSON.stringify({
        key: record.key,
        name: record.name,
        cap: record.capUsd,
        expires,
      })
    )
  } catch {
    /* ignore quota/private-mode errors */
  }
  return expires
}

export function clearSavedPoolKey(poolType: PublicPoolType): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(getSavedKeyStorageKey(poolType))
    if (poolType === 'llm') {
      window.localStorage.removeItem(LEGACY_LLM_STORAGE_KEY)
    }
  } catch {
    /* ignore storage errors */
  }
}
