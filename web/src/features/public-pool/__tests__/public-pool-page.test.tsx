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
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StrictMode, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ThemeProvider, useTheme } from '@/context/theme-provider'
import { THEME_STORAGE_KEYS } from '@/lib/theme-storage'

import { PublicPoolPage } from '../index'
import { getSavedKeyStorageKey } from '../constants'

vi.mock('@tanstack/react-router', () => ({
  Link: (props: { to: string; children: ReactNode; className?: string }) => (
    <a href={props.to} className={props.className}>
      {props.children}
    </a>
  ),
}))

vi.mock('@/components/layout', () => ({
  MoyanPublicLayout: (props: { children: ReactNode }) => <div>{props.children}</div>,
  PublicLayout: (props: { children: ReactNode }) => <div>{props.children}</div>,
}))

vi.mock('@/components/page-transition', () => ({
  PageTransition: (props: { children: ReactNode; className?: string }) => (
    <div className={props.className}>{props.children}</div>
  ),
}))

vi.mock('@/hooks/use-status', () => ({
  useStatus: () => ({ status: null, loading: false, error: null }),
}))

vi.mock('../components/shared-pool-section', () => ({
  SharedPoolSection: () => <div data-testid='shared-pool-section' />,
}))

vi.mock('@/components/turnstile', () => ({
  Turnstile: (props: { onVerify: (token: string) => void }) => (
    <button
      type='button'
      onClick={() => props.onVerify('verified-turnstile-token')}
    >
      Verify Turnstile
    </button>
  ),
}))

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const novelaiConfig = {
  success: true,
  data: {
    pool_type: 'novelai',
    available: true,
    reason: '',
    turnstile_enabled: true,
    turnstile_site_key: 'site-key',
    daily_cap_count: 50,
    daily_cap_images: 20,
  },
}

const usagePayload = {
  success: true,
  data: {
    name: 'visitor-key',
    key_kind: 'novelai',
    key_prefix: 'nai-',
    model_limits_enabled: true,
    model_limits: { 'nai-diffusion-5-full': true },
    expires_at: 0,
    public_pool: {
      is_pool_child: true,
      pool_type: 'novelai',
      reset_at: Math.floor(Date.now() / 1000) + 3600,
      pool_available: true,
      daily_cap_count: 50,
      daily_used_count: 5,
      daily_cap_images: 20,
      daily_used_images: 4,
    },
  },
}

const logsPayload = {
  success: true,
  data: [
    {
      id: 1,
      type: 2,
      created_at: Math.floor(Date.now() / 1000) - 60,
      model_name: 'nai-diffusion-5-full',
      use_time: 4,
      quota: 0,
      other: JSON.stringify({
        billing_source: 'contributed_pool',
        image_count: 1,
        image_size: '832x1216',
      }),
    },
  ],
}

describe('PublicPoolPage', () => {
  beforeEach(() => {
    window.localStorage.clear()
    window.history.replaceState(null, '', '/novelai')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    window.history.replaceState(null, '', '/')
  })

  it('redeems OAuth ticket once under StrictMode, strips fragment, and keeps key in memory until remembered', async () => {
    window.history.replaceState(null, '', '/novelai#ticket=one-time-ticket')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => {
      const target = String(url)
      if (target.startsWith('/api/public_key/config')) {
        return Promise.resolve(jsonResponse(novelaiConfig))
      }
      if (target === '/api/public_key/redeem') {
        return Promise.resolve(
          jsonResponse({
            success: true,
            data: {
              key: 'nai-claimed-novelai-key',
              pool_type: 'novelai',
              discord_name: 'moyan',
              existing: false,
              daily_cap_count: 50,
              daily_cap_images: 20,
            },
          })
        )
      }
      if (target === '/api/usage/token/') {
        return Promise.resolve(jsonResponse(usagePayload))
      }
      if (target === '/api/log/token') {
        return Promise.resolve(jsonResponse(logsPayload))
      }
      return Promise.reject(new Error(`unexpected fetch: ${target}`))
    })

    const user = userEvent.setup()
    render(
      <StrictMode>
        <PublicPoolPage poolType='novelai' />
      </StrictMode>
    )

    expect(window.location.hash).toBe('')
    await waitFor(() =>
      expect(
        screen.getByText('Daily Image & Request Limits')
      ).toBeInTheDocument()
    )
    expect(screen.getByText('16 images')).toBeInTheDocument()
    expect(screen.getByText('45')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('$')
    expect(document.body.textContent).not.toContain('Input Tokens')

    const redeemCalls = fetchMock.mock.calls.filter(
      ([url]) => String(url) === '/api/public_key/redeem'
    )
    expect(redeemCalls).toHaveLength(1)
    expect(redeemCalls[0][1]).toMatchObject({
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    })

    // Option B security default: newly claimed key is NOT written to localStorage.
    expect(
      window.localStorage.getItem(getSavedKeyStorageKey('novelai'))
    ).toBeNull()

    const rememberCheckbox = screen.getByRole('checkbox', {
      name: /Remember on this device/,
    })
    expect(rememberCheckbox).not.toBeChecked()

    await user.click(rememberCheckbox)
    expect(
      window.localStorage.getItem(getSavedKeyStorageKey('novelai'))
    ).toContain('nai-claimed-novelai-key')

    await user.click(rememberCheckbox)
    expect(
      window.localStorage.getItem(getSavedKeyStorageKey('novelai'))
    ).toBeNull()
  })

  it('clears manual key input, omits credentials, unlocks 429 via Turnstile, and retries query', async () => {
    let usageAttempts = 0
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => {
      const target = String(url)
      if (target.startsWith('/api/public_key/config')) {
        return Promise.resolve(jsonResponse(novelaiConfig))
      }
      if (target === '/api/usage/token/') {
        usageAttempts += 1
        if (usageAttempts === 1) {
          return Promise.resolve(jsonResponse({ success: false }, 429))
        }
        return Promise.resolve(jsonResponse(usagePayload))
      }
      if (target.startsWith('/api/public_key/unlock?turnstile=')) {
        return Promise.resolve(jsonResponse({ success: true }))
      }
      if (target === '/api/log/token') {
        return Promise.resolve(jsonResponse(logsPayload))
      }
      return Promise.reject(new Error(`unexpected fetch: ${target}`))
    })

    const user = userEvent.setup()
    render(<PublicPoolPage poolType='novelai' />)

    const input = await screen.findByLabelText('API Key')
    await user.type(input, 'sk-manual-secret-key')
    await user.click(screen.getByRole('button', { name: 'Query' }))

    expect(input).toHaveValue('')
    await waitFor(() =>
      expect(
        screen.getByText(
          'Too many queries. Complete the verification below to continue.'
        )
      ).toBeInTheDocument()
    )

    const verifyButtons = screen.getAllByRole('button', {
      name: 'Verify Turnstile',
    })
    await user.click(verifyButtons[0])

    await waitFor(() =>
      expect(
        screen.getByText('Daily Image & Request Limits')
      ).toBeInTheDocument()
    )
    expect(screen.getByText('16 images')).toBeInTheDocument()
    expect(screen.getByText('45')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('$')
    expect(document.body.textContent).not.toContain('Input Tokens')

    const usageCall = fetchMock.mock.calls.find(
      ([url]) => String(url) === '/api/usage/token/'
    )
    expect(usageCall?.[1]).toMatchObject({
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      headers: { Authorization: 'Bearer sk-manual-secret-key' },
    })
    expect(
      window.localStorage.getItem(getSavedKeyStorageKey('novelai'))
    ).toBeNull()
  })

  it('defaults novelai route to light mode under dark OS when no theme is saved, respects explicit preference, and restores on unmount', async () => {
    const originalMatchMedia = window.matchMedia
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query === '(prefers-color-scheme: dark)',
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(novelaiConfig))

    try {
      function ThemeProbe() {
        const { theme, resolvedTheme, setTheme } = useTheme()
        return (
          <div>
            <span data-testid='theme-state'>
              {theme}:{resolvedTheme}
            </span>
            <button type='button' onClick={() => setTheme('dark')}>
              Force Dark
            </button>
          </div>
        )
      }

      const user = userEvent.setup()
      const { rerender, unmount } = render(
        <ThemeProvider>
          <ThemeProbe />
          <PublicPoolPage poolType='novelai' />
        </ThemeProvider>
      )

      await waitFor(() =>
        expect(screen.getByTestId('theme-state')).toHaveTextContent(
          'light:light'
        )
      )
      expect(document.documentElement).toHaveClass('light')
      expect(window.localStorage.getItem(THEME_STORAGE_KEYS.mode)).toBeNull()

      rerender(
        <ThemeProvider>
          <ThemeProbe />
          <PublicPoolPage poolType='llm' />
        </ThemeProvider>
      )
      await waitFor(() =>
        expect(screen.getByTestId('theme-state')).toHaveTextContent(
          'system:dark'
        )
      )
      expect(document.documentElement).toHaveClass('dark')

      rerender(
        <ThemeProvider>
          <ThemeProbe />
          <PublicPoolPage poolType='novelai' />
        </ThemeProvider>
      )
      await waitFor(() =>
        expect(screen.getByTestId('theme-state')).toHaveTextContent(
          'light:light'
        )
      )

      await user.click(screen.getByRole('button', { name: 'Force Dark' }))
      await waitFor(() =>
        expect(screen.getByTestId('theme-state')).toHaveTextContent('dark:dark')
      )
      expect(window.localStorage.getItem(THEME_STORAGE_KEYS.mode)).toBe('dark')
      unmount()
    } finally {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: originalMatchMedia,
      })
    }
  })
})
