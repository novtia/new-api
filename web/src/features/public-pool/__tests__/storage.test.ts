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
import { beforeEach, describe, expect, it } from 'vitest'

import {
  getSavedKeyStorageKey,
  LEGACY_LLM_STORAGE_KEY,
  SAVED_KEY_TTL_MS,
} from '../constants'
import { clearSavedPoolKey, loadSavedPoolKey, savePoolKey } from '../lib/storage'

describe('public pool storage', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('persists and loads a valid key record per pool type without USD caps for novelai', () => {
    const expires = savePoolKey('novelai', {
      key: 'nai-test',
      name: 'alice',
      capImages: 20,
      capCount: 50,
    })

    expect(expires).toBeGreaterThan(Date.now() + SAVED_KEY_TTL_MS - 5000)
    expect(loadSavedPoolKey('novelai')).toMatchObject({
      key: 'nai-test',
      name: 'alice',
      capImages: 20,
      capCount: 50,
      fromSaved: true,
      persisted: true,
    })
    expect(loadSavedPoolKey('novelai')?.capUsd).toBeUndefined()
    expect(loadSavedPoolKey('llm')).toBeNull()
  })

  it('reads legacy moyan_public_key for llm and removes it on clear', () => {
    window.localStorage.setItem(
      LEGACY_LLM_STORAGE_KEY,
      JSON.stringify({
        key: 'sk-legacy',
        name: 'bob',
        cap: 10,
        expires: Date.now() + 60_000,
      })
    )

    expect(loadSavedPoolKey('llm')?.key).toBe('sk-legacy')
    clearSavedPoolKey('llm')
    expect(window.localStorage.getItem(LEGACY_LLM_STORAGE_KEY)).toBeNull()
  })

  it('clears expired and malformed entries safely', () => {
    window.localStorage.setItem(
      getSavedKeyStorageKey('llm'),
      JSON.stringify({ key: 'sk-expired', expires: Date.now() - 1000 })
    )
    expect(loadSavedPoolKey('llm')).toBeNull()
    expect(window.localStorage.getItem(getSavedKeyStorageKey('llm'))).toBeNull()

    window.localStorage.setItem(getSavedKeyStorageKey('novelai'), '{broken')
    expect(loadSavedPoolKey('novelai')).toBeNull()
    expect(
      window.localStorage.getItem(getSavedKeyStorageKey('novelai'))
    ).toBeNull()
  })
})
