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

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import { ExtensionPanel } from '../components/extension-panel'

vi.mock('@/hooks/use-copy-to-clipboard', () => ({
  useCopyToClipboard: () => ({
    copiedText: null,
    copyToClipboard: vi.fn().mockResolvedValue(true),
  }),
}))

function renderPanel() {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  })
  const onAuthError = vi.fn()
  const utils = render(
    <QueryClientProvider client={client}>
      <ExtensionPanel onAuthError={onAuthError} />
    </QueryClientProvider>
  )
  return { ...utils, onAuthError }
}

describe('ExtensionPanel', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('shows unavailable empty state when packages are not published', async () => {
    vi.spyOn(api, 'get').mockImplementation(async (url: string) => {
      if (url === '/api/gallery/extension/meta') {
        return { data: { success: true, data: { available: false, targets: {} } } }
      }
      return {
        data: { success: true, data: { items: [], max_active: 5 } },
      }
    })

    renderPanel()

    expect(
      await screen.findByText('Extension packages are not published yet')
    ).toBeInTheDocument()
    expect(screen.getByText('No active extension tokens yet.')).toBeInTheDocument()
  })

  it('shows download links and unsigned Firefox warning when packages exist', async () => {
    vi.spyOn(api, 'get').mockImplementation(async (url: string) => {
      if (url === '/api/gallery/extension/meta') {
        return {
          data: {
            success: true,
            data: {
              available: true,
              version: '1.0.0',
              targets: {
                chromium: {
                  available: true,
                  filename: 'moyan-gallery-extension-chromium.zip',
                  size_bytes: 20480,
                  sha256: 'a'.repeat(64),
                  download_url: '/api/gallery/extension/download?target=chromium',
                },
                firefox: {
                  available: true,
                  filename: 'moyan-gallery-extension-firefox.xpi',
                  size_bytes: 20512,
                  sha256: 'b'.repeat(64),
                  signed: false,
                  download_url: '/api/gallery/extension/download?target=firefox',
                },
              },
              limits: {
                max_file_bytes: 20 * 1024 * 1024,
                max_image_pixels: 40_000_000,
                max_image_edge: 8192,
              },
            },
          },
        }
      }
      return { data: { success: true, data: { items: [], max_active: 5 } } }
    })

    renderPanel()

    expect(await screen.findByText(/v1\.0\.0/)).toBeInTheDocument()
    expect(
      screen.getByText(/Firefox package is unsigned/i)
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: /Download Chromium/i })
    ).toHaveAttribute('href', '/api/gallery/extension/download?target=chromium')
  })

  it('validates token name, displays created token once, and clears it on dismiss', async () => {
    const user = userEvent.setup()
    const createdToken = `mgext_${'f'.repeat(64)}`
    let tokens: Array<Record<string, unknown>> = []

    vi.spyOn(api, 'get').mockImplementation(async (url: string) => {
      if (url === '/api/gallery/extension/meta') {
        return { data: { success: true, data: { available: false, targets: {} } } }
      }
      return { data: { success: true, data: { items: tokens, max_active: 5 } } }
    })
    vi.spyOn(api, 'post').mockImplementation(async (url: string) => {
      if (url === '/api/gallery/extension/tokens') {
        const item = {
          id: 9,
          gallery_user_id: 7,
          name: 'Office Edge',
          token_prefix: createdToken.slice(0, 14),
          created_at: 1735600000,
          last_used_at: 0,
          expires_at: 1743376000,
          revoked_at: 0,
        }
        tokens = [item]
        return { data: { success: true, data: { token: createdToken, item } } }
      }
      return { data: { success: true, data: {} } }
    })

    renderPanel()

    await user.click(await screen.findByRole('button', { name: 'Generate token' }))
    expect(await screen.findByText('Token name is required')).toBeInTheDocument()

    await user.type(screen.getByLabelText('Token name'), 'Office Edge')
    await user.click(screen.getByRole('button', { name: 'Generate token' }))

    expect(await screen.findByText(createdToken)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByText(createdToken)).not.toBeInTheDocument()
    expect(await screen.findByText('Office Edge')).toBeInTheDocument()
  })

  it('supports cancel and confirm flows for single and bulk revoke', async () => {
    const user = userEvent.setup()
    let tokens = [
      {
        id: 1,
        gallery_user_id: 7,
        name: 'Desktop',
        token_prefix: 'mgext_11111111',
        created_at: 1735600000,
        last_used_at: 1735600100,
        expires_at: 1743376000,
        revoked_at: 0,
      },
      {
        id: 2,
        gallery_user_id: 7,
        name: 'Laptop',
        token_prefix: 'mgext_22222222',
        created_at: 1735600000,
        last_used_at: 0,
        expires_at: 1743376000,
        revoked_at: 0,
      },
    ]

    vi.spyOn(api, 'get').mockImplementation(async (url: string) => {
      if (url === '/api/gallery/extension/meta') {
        return { data: { success: true, data: { available: false, targets: {} } } }
      }
      return { data: { success: true, data: { items: tokens, max_active: 5 } } }
    })
    const delSpy = vi.spyOn(api, 'delete').mockImplementation(async () => {
      tokens = tokens.slice(1)
      return { data: { success: true, data: { revoked: 1 } } }
    })
    const postSpy = vi.spyOn(api, 'post').mockImplementation(async () => {
      tokens = []
      return { data: { success: true, data: { revoked: 1 } } }
    })

    renderPanel()

    await screen.findByText('Desktop')
    await user.click(screen.getByRole('button', { name: 'Revoke all' }))
    await user.click(await screen.findByRole('button', { name: 'Cancel' }))
    expect(postSpy).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Revoke all' }))
    const revokeAllButtons = await screen.findAllByRole('button', {
      name: 'Revoke all',
    })
    const confirmRevokeAll = revokeAllButtons.at(-1)
    if (!confirmRevokeAll) throw new Error('missing confirm Revoke all button')
    await user.click(confirmRevokeAll)
    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(
        '/api/gallery/extension/tokens/revoke-all',
        {},
        expect.anything()
      )
    )
    await waitFor(() =>
      expect(screen.queryByText('Desktop')).not.toBeInTheDocument()
    )

    // Single revoke cancel + confirm with a fresh mount.
    tokens = [
      {
        id: 2,
        gallery_user_id: 7,
        name: 'Laptop',
        token_prefix: 'mgext_22222222',
        created_at: 1735600000,
        last_used_at: 0,
        expires_at: 1743376000,
        revoked_at: 0,
      },
    ]
    const utils2 = renderPanel()
    const laptopLabel = await waitFor(() => utils2.getByText('Laptop'))
    expect(laptopLabel).toBeInTheDocument()
    const revokeBtn = utils2.getAllByRole('button', { name: 'Revoke' }).at(0)
    if (!revokeBtn) throw new Error('missing Revoke button')
    await user.click(revokeBtn)
    await user.click(await screen.findByRole('button', { name: 'Cancel' }))
    expect(delSpy).not.toHaveBeenCalled()

    await user.click(revokeBtn)
    const confirmButtons = await screen.findAllByRole('button', {
      name: 'Revoke',
    })
    const confirmRevoke = confirmButtons.at(-1)
    if (!confirmRevoke) throw new Error('missing confirm Revoke button')
    await user.click(confirmRevoke)
    await waitFor(() =>
      expect(delSpy).toHaveBeenCalledWith(
        '/api/gallery/extension/tokens/2',
        expect.anything()
      )
    )
  })

  it('shows error state and retries loading tokens', async () => {
    const user = userEvent.setup()
    let fail = true
    vi.spyOn(api, 'get').mockImplementation(async (url: string) => {
      if (url === '/api/gallery/extension/meta') {
        return { data: { success: true, data: { available: false, targets: {} } } }
      }
      if (fail) {
        throw new Error('network error')
      }
      return { data: { success: true, data: { items: [], max_active: 5 } } }
    })

    renderPanel()

    expect(await screen.findByText('Failed to load extension tokens')).toBeInTheDocument()
    fail = false
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('No active extension tokens yet.')).toBeInTheDocument()
  })
})
