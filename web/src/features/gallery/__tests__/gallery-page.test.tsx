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
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ThemeProvider } from '@/context/theme-provider'
import { api } from '@/lib/api'
import { useAuthStore } from '@/stores/auth-store'

import { GalleryPage } from '../index'

vi.mock('@tanstack/react-router', () => ({
  Link: (props: { to: string; children: ReactNode; className?: string }) => (
    <a href={props.to} className={props.className}>
      {props.children}
    </a>
  ),
  useNavigate: () => vi.fn(),
}))

vi.mock('@/components/layout', () => ({
  MoyanPublicLayout: (props: { children: ReactNode }) => <div>{props.children}</div>,
  PublicLayout: (props: { children: ReactNode }) => <div>{props.children}</div>,
}))

vi.mock('@/hooks/use-copy-to-clipboard', () => ({
  useCopyToClipboard: () => ({
    copiedText: null,
    copyToClipboard: vi.fn().mockResolvedValue(true),
  }),
}))

const mockQuota = {
  private_limit_bytes: 1024 * 1024 * 1024,
  private_used_bytes: 128 * 1024 * 1024,
  private_remaining_bytes: 896 * 1024 * 1024,
  total_private_used_bytes: 128 * 1024 * 1024,
  public_used_bytes: 2 * 1024 * 1024 * 1024,
  public_remaining_bytes: 40 * 1024 * 1024 * 1024,
  reserve_bytes: 2 * 1024 * 1024 * 1024,
  disk_total_bytes: 100 * 1024 * 1024 * 1024,
  disk_free_bytes: 42 * 1024 * 1024 * 1024,
}

const mockArtworks = [
  {
    id: 1,
    owner_id: 7,
    gallery_id: 10,
    title: 'Moonlit Conservatory',
    original_filename: 'moon.png',
    source_path: 'moon.png',
    visibility: 'public',
    effective_visibility: 'public',
    is_r18: true,
    width: 832,
    height: 1216,
    mime_type: 'image/png',
    size_bytes: 1500000,
    thumb_bytes: 50000,
    sha256: 'abc123',
    model: 'nai-diffusion-5-full',
    steps: 28,
    scale: 5.2,
    cfg_rescale: 0.25,
    sampler: 'k_euler_ancestral',
    noise_schedule: 'karras',
    seed: '3849201742',
    artists: ['ciloranko'],
    prompt: 'artist:ciloranko, moonlit glass conservatory',
    undesired: 'lowres',
    characters: [],
    has_metadata: true,
    likes_count: 12,
    liked: false,
    sort_order: 0,
    created_at: Math.floor(Date.now() / 1000) - 3600,
    updated_at: Math.floor(Date.now() / 1000) - 3600,
    author_name: 'moyan',
    author_avatar_url: '',
    thumb_url: '/api/gallery-media/1/thumb',
    file_url: '/api/gallery-media/1/file',
    download_url: '/api/gallery-media/1/file?download=1',
    can_edit: true,
  },
  {
    id: 2,
    owner_id: 7,
    gallery_id: 10,
    title: 'Dawn Observatory',
    original_filename: 'dawn.png',
    source_path: 'dawn.png',
    visibility: 'public',
    effective_visibility: 'public',
    is_r18: false,
    width: 1216,
    height: 832,
    mime_type: 'image/png',
    size_bytes: 1400000,
    thumb_bytes: 45000,
    sha256: 'def456',
    model: 'nai-diffusion-5-full',
    steps: 28,
    scale: 5.0,
    cfg_rescale: 0.2,
    sampler: 'k_euler_ancestral',
    noise_schedule: 'karras',
    seed: '1029384756',
    artists: ['ciloranko'],
    prompt: 'artist:ciloranko, dawn observatory',
    undesired: 'lowres',
    characters: [],
    has_metadata: true,
    likes_count: 4,
    liked: false,
    sort_order: 1,
    created_at: Math.floor(Date.now() / 1000) - 7200,
    updated_at: Math.floor(Date.now() / 1000) - 7200,
    author_name: 'moyan',
    author_avatar_url: '',
    thumb_url: '/api/gallery-media/2/thumb',
    file_url: '/api/gallery-media/2/file',
    download_url: '/api/gallery-media/2/file?download=1',
    can_edit: true,
  },
]

describe('GalleryPage', () => {
  beforeEach(() => {
    window.localStorage.clear()
    useAuthStore.getState().auth.setUser({
      id: 7,
      username: 'moyan',
      display_name: 'moyan',
      role: 1,
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    useAuthStore.getState().auth.reset('complete')
  })

  it('defaults to light theme under dark OS, displays dynamic quota, blurs R18 by default, and opens floating lightbox', async () => {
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

    vi.spyOn(api, 'get').mockImplementation((url: string) => {
      if (url === '/api/gallery/auth/me') {
        return Promise.resolve({
          data: {
            success: true,
            data: {
              user: {
                id: 7,
                discord_id: '123456789012345678',
                username: 'moyan_dc',
                display_name: 'moyan',
                avatar_url: '',
                is_admin: false,
              },
              discord_available: true,
              turnstile_enabled: false,
              turnstile_site_key: '',
            },
          },
        })
      }
      if (url === '/api/gallery/quota') {
        return Promise.resolve({ data: { success: true, data: mockQuota } })
      }
      if (url === '/api/gallery/collections') {
        return Promise.resolve({
          data: {
            success: true,
            data: {
              items: [
                {
                  id: 10,
                  owner_id: 7,
                  name: 'Starlight',
                  description: '',
                  visibility: 'private',
                  sort_order: 0,
                  created_at: 100,
                  updated_at: 100,
                  count: 1,
                  cover_url: '/api/gallery-media/1/thumb',
                  cover_is_r18: true,
                  author_name: 'moyan',
                  editable: true,
                },
              ],
              counts: { all: 1, fav: 0, recent: 1 },
            },
          },
        })
      }
      if (url === '/api/gallery/artists') {
        return Promise.resolve({
          data: { success: true, data: [{ name: 'ciloranko', count: 1 }] },
        })
      }
      if (url.startsWith('/api/gallery/artworks')) {
        return Promise.resolve({
          data: {
            success: true,
            data: { items: mockArtworks, total: 1, page: 1, page_size: 60 },
          },
        })
      }
      return Promise.reject(new Error(`unexpected GET ${url}`))
    })

    try {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      })
      const user = userEvent.setup()
      render(
        <QueryClientProvider client={client}>
          <ThemeProvider>
            <GalleryPage />
          </ThemeProvider>
        </QueryClientProvider>
      )

      await waitFor(() =>
        expect(screen.getByText('128 MB / 1 GB')).toBeInTheDocument()
      )
      expect(screen.getByText('40 GB')).toBeInTheDocument()
      expect(document.documentElement).toHaveClass('light')

      // R18 card starts blurred and reveals on first click, then opens lightbox on second click.
      const card = screen.getByLabelText('Moonlit Conservatory (R18)')
      expect(screen.getByText('Click to reveal')).toBeInTheDocument()

      await user.click(card)
      await waitFor(() =>
        expect(screen.queryByText('Click to reveal')).not.toBeInTheDocument()
      )

      await user.click(card)
      const dialog = await screen.findByRole('dialog', {
        name: 'Artwork preview',
      })
      expect(within(dialog).getByText('moyan')).toBeInTheDocument()
      expect(within(dialog).getByText('ciloranko')).toBeInTheDocument()
      expect(within(dialog).queryByText(/#/)).not.toBeInTheDocument()

      // Lightbox preview images are non-draggable and internal/lightbox drags do not trigger upload overlay.
      const dialogImgs = dialog.querySelectorAll('img')
      expect(dialogImgs.length).toBeGreaterThan(0)
      for (const img of dialogImgs) {
        expect(img).toHaveAttribute('draggable', 'false')
      }
      fireEvent.dragEnter(window, { dataTransfer: { types: ['Files'] } })
      expect(
        screen.queryByText('Drop files to upload to Community Gallery')
      ).not.toBeInTheDocument()

      // Owner can delete their own artwork from the lightbox.
      const deleteSpy = vi
        .spyOn(api, 'post')
        .mockResolvedValue({ data: { success: true, data: { deleted: 1 } } })
      await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
      const confirmDialog = await screen.findByRole('alertdialog')
      await user.click(
        within(confirmDialog).getByRole('button', { name: 'Continue' })
      )
      await waitFor(() =>
        expect(deleteSpy).toHaveBeenCalledWith(
          '/api/gallery/artworks/batch-delete',
          { ids: [1] },
          expect.objectContaining({ skipAuthRefresh: true })
        )
      )

      // Toggle Blur R18 persists to localStorage.
      await user.keyboard('{Escape}')
      await user.click(screen.getByRole('button', { name: 'Blur R18' }))
      expect(window.localStorage.getItem('moyan_gallery_blur_r18')).toBe(
        'false'
      )

      // Multi-select via Ctrl+A, right-click multi-select context menu (regression for GroupLabel crash), and clear via Esc.
      await user.keyboard('{Control>}a{/Control}')
      expect(await screen.findByText('Selected')).toBeInTheDocument()
      await user.pointer({ keys: '[MouseRight]', target: card })
      expect(await screen.findByText('2 selected')).toBeInTheDocument()
      expect(
        screen.getByRole('menuitem', { name: /Clear selection/ })
      ).toBeInTheDocument()
      await user.keyboard('{Escape}')
      await user.keyboard('{Escape}')
      await waitFor(() =>
        expect(screen.queryByText('Selected')).not.toBeInTheDocument()
      )

      // Keyboard shortcuts dialog via '?'.
      await user.keyboard('?')
      expect(
        await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })
      ).toBeInTheDocument()
      await user.keyboard('{Escape}')

      // Right-click context menu on artwork card.
      await user.pointer({ keys: '[MouseRight]', target: card })
      expect(
        await screen.findByRole('menuitem', { name: /View full/ })
      ).toBeInTheDocument()
      expect(
        screen.getByRole('menuitem', { name: /Copy prompt/ })
      ).toBeInTheDocument()
    } finally {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: originalMatchMedia,
      })
    }
  })

  it('ignores New API user state and opens Discord sign-in dialog when uploading unauthenticated', async () => {
    vi.spyOn(api, 'get').mockImplementation((url: string) => {
      if (url === '/api/gallery/auth/me') {
        return Promise.resolve({
          data: {
            success: true,
            data: {
              user: null,
              discord_available: true,
              turnstile_enabled: false,
              turnstile_site_key: '',
            },
          },
        })
      }
      if (url === '/api/gallery/quota') {
        return Promise.resolve({ data: { success: true, data: mockQuota } })
      }
      if (url === '/api/gallery/collections') {
        return Promise.resolve({
          data: {
            success: true,
            data: { items: [], counts: { all: 0, fav: 0, recent: 0 } },
          },
        })
      }
      if (url === '/api/gallery/artists') {
        return Promise.resolve({ data: { success: true, data: [] } })
      }
      if (url.startsWith('/api/gallery/artworks')) {
        return Promise.resolve({
          data: {
            success: true,
            data: { items: [], total: 0, page: 1, page_size: 60 },
          },
        })
      }
      return Promise.reject(new Error(`unexpected GET ${url}`))
    })

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const user = userEvent.setup()
    render(
      <QueryClientProvider client={client}>
        <ThemeProvider>
          <GalleryPage />
        </ThemeProvider>
      </QueryClientProvider>
    )

    const discordBtn = await screen.findByRole('button', {
      name: 'Sign in with Discord',
    })
    expect(discordBtn).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Upload' }))
    expect(
      await screen.findByText('Continue with Discord')
    ).toBeInTheDocument()
  })

  it('loads the next page when scrolled past two-thirds for both All and collection views', async () => {
    const requestedPages: Array<{ scope: string; page: string }> = []
    const [firstMock, secondMock] = mockArtworks
    if (!firstMock || !secondMock) throw new Error('missing mock artworks')
    const page1Items = Array.from({ length: 60 }, (_, idx) => ({
      ...firstMock,
      id: idx + 1,
      title: `Art ${idx + 1}`,
    }))
    const page2Items = [{ ...secondMock, id: 61, title: 'Art 61' }]
    const scrollToSpy = vi
      .spyOn(window, 'scrollTo')
      .mockImplementation(() => {})
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains('w-full') && this.parentElement?.classList.contains('flex-col')) {
          return {
            top: 0,
            bottom: 3000,
            left: 0,
            right: 1000,
            width: 1000,
            height: 3000,
            x: 0,
            y: 0,
            toJSON: () => ({}),
          }
        }
        return {
          top: 0,
          bottom: 0,
          left: 0,
          right: 0,
          width: 0,
          height: 0,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }
      })

    vi.spyOn(api, 'get').mockImplementation((url: string) => {
      if (url === '/api/gallery/auth/me') {
        return Promise.resolve({
          data: {
            success: true,
            data: {
              user: null,
              discord_available: true,
              turnstile_enabled: false,
              turnstile_site_key: '',
            },
          },
        })
      }
      if (url === '/api/gallery/quota') {
        return Promise.resolve({ data: { success: true, data: mockQuota } })
      }
      if (url === '/api/gallery/collections') {
        return Promise.resolve({
          data: {
            success: true,
            data: {
              items: [
                {
                  id: 10,
                  owner_id: 7,
                  name: 'Starlight',
                  description: '',
                  visibility: 'public',
                  sort_order: 0,
                  created_at: 100,
                  updated_at: 100,
                  count: 61,
                  cover_url: '',
                  cover_is_r18: false,
                  author_name: 'moyan',
                  editable: false,
                },
              ],
              counts: { all: 61, fav: 0, recent: 61 },
            },
          },
        })
      }
      if (url === '/api/gallery/artists') {
        return Promise.resolve({ data: { success: true, data: [] } })
      }
      if (url.startsWith('/api/gallery/artworks')) {
        const parsed = new URL(url, 'https://moyan.ink')
        const scope = parsed.searchParams.get('scope') ?? 'all'
        const page = parsed.searchParams.get('page') ?? '1'
        requestedPages.push({ scope, page })
        return Promise.resolve({
          data: {
            success: true,
            data: {
              items: page === '2' ? page2Items : page1Items,
              total: 61,
              page: Number(page),
              page_size: 60,
            },
          },
        })
      }
      return Promise.reject(new Error(`unexpected GET ${url}`))
    })

    try {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      })
      const user = userEvent.setup()
      render(
        <QueryClientProvider client={client}>
          <ThemeProvider>
            <GalleryPage />
          </ThemeProvider>
        </QueryClientProvider>
      )

      await waitFor(() =>
        expect(requestedPages).toContainEqual({ scope: 'all', page: '1' })
      )
      expect(requestedPages).not.toContainEqual({ scope: 'all', page: '2' })

      // Simulate scrolling so 2/3 of the 3000px grid (2000px) is past the viewport bottom.
      rectSpy.mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains('w-full') && this.parentElement?.classList.contains('flex-col')) {
          return {
            top: -1300,
            bottom: 1700,
            left: 0,
            right: 1000,
            width: 1000,
            height: 3000,
            x: 0,
            y: -1300,
            toJSON: () => ({}),
          }
        }
        return {
          top: 0,
          bottom: 0,
          left: 0,
          right: 0,
          width: 0,
          height: 0,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }
      })
      fireEvent.scroll(window)

      await waitFor(() =>
        expect(requestedPages).toContainEqual({ scope: 'all', page: '2' })
      )
      expect(
        await screen.findByText('All 61 artworks loaded')
      ).toBeInTheDocument()

      // Switch to a collection view — resets scroll and applies the same infinite scroll.
      await user.click(screen.getByRole('button', { name: /Starlight/ }))
      expect(scrollToSpy).toHaveBeenCalledWith({ top: 0 })
      await waitFor(() =>
        expect(requestedPages).toContainEqual({ scope: '10', page: '2' })
      )
    } finally {
      rectSpy.mockRestore()
      scrollToSpy.mockRestore()
    }
  })
})
