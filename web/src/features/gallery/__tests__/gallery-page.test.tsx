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
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
  MoyanPublicLayout: (props: {
    children: ReactNode
    leftContent?: ReactNode
  }) => (
    <div>
      <header data-testid='mock-moyan-header'>{props.leftContent}</header>
      {props.children}
    </div>
  ),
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
    drag_url: '/api/gallery-media/1/file?exp=9999999999&sig=stale1&mode=drag',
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
    drag_url: '/api/gallery-media/2/file?exp=9999999999&sig=stale2&mode=drag',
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
      if (url === '/api/gallery/artworks/1') {
        return Promise.resolve({
          data: {
            success: true,
            data: {
              ...mockArtworks[0],
              drag_url:
                '/api/gallery-media/1/file?exp=9999999999&sig=fresh1&mode=drag',
            },
          },
        })
      }
      if (url === '/api/gallery/artworks/2') {
        return Promise.resolve({
          data: {
            success: true,
            data: {
              ...mockArtworks[1],
              drag_url:
                '/api/gallery-media/2/file?exp=9999999999&sig=fresh2&mode=drag',
            },
          },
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

      // Sidebar toggle sits inside the shared top navigation header.
      const header = screen.getByTestId('mock-moyan-header')
      const sidebarToggle = within(header).getByRole('button', {
        name: 'Toggle gallery sidebar',
      })
      expect(sidebarToggle).toHaveAttribute('aria-pressed', 'true')
      await user.click(sidebarToggle)
      expect(sidebarToggle).toHaveAttribute('aria-pressed', 'false')
      await user.click(sidebarToggle)
      expect(sidebarToggle).toHaveAttribute('aria-pressed', 'true')

      // R18 card starts blurred: img is non-draggable and dragging card only exposes internal move ID.
      const card = screen.getByLabelText('Moonlit Conservatory (R18)')
      const cardImg = within(card).getByRole('img', {
        name: 'Moonlit Conservatory',
      })
      expect(card).toHaveAttribute('draggable', 'true')
      expect(cardImg).toHaveAttribute('draggable', 'false')
      expect(screen.getByText('Click to reveal')).toBeInTheDocument()
      const blurredData = new Map<string, string>()
      const blurredTransfer = {
        effectAllowed: 'none',
        setData: vi.fn((type: string, value: string) => {
          blurredData.set(type, value)
        }),
      }
      fireEvent.dragStart(card, { dataTransfer: blurredTransfer })
      expect(blurredTransfer.effectAllowed).toBe('move')
      expect(blurredData.get('application/x-nai-card-id')).toBe('1')
      expect(blurredData.has('text/uri-list')).toBe(false)
      expect(blurredData.has('DownloadURL')).toBe(false)
      fireEvent.dragEnd(card)

      // Reveals on first click: stripped JPEG thumbnail stays non-draggable so a fast first drag
      // before the 2MB original finishes loading exposes drag_url (not the metadata-less thumbnail).
      await user.click(card)
      await waitFor(() =>
        expect(screen.queryByText('Click to reveal')).not.toBeInTheDocument()
      )
      expect(cardImg).toHaveAttribute('draggable', 'false')
      expect(card).toHaveAttribute('draggable', 'true')

      const fastFirstDragData = new Map<string, string>()
      const fastFirstTransfer = {
        effectAllowed: 'none',
        setData: vi.fn((type: string, value: string) => {
          fastFirstDragData.set(type, value)
        }),
      }
      fireEvent.dragStart(card, { dataTransfer: fastFirstTransfer })
      const expectedGridDragUrl = `${window.location.origin}/api/gallery-media/1/file?exp=9999999999&sig=stale1&mode=drag`
      expect(fastFirstTransfer.effectAllowed).toBe('copyMove')
      expect(fastFirstDragData.get('text/uri-list')).toBe(expectedGridDragUrl)
      expect(fastFirstDragData.has('DownloadURL')).toBe(false)
      fireEvent.dragEnd(card)

      // Pressing/hovering a revealed grid card mounts the original file <img> layer; once loaded,
      // the full-res <img> takes over native dragging while <article> and thumbnail stay non-draggable.
      fireEvent.pointerDown(card)
      const fullCardImg = await waitFor(() => {
        const el = card.querySelector('img[data-gallery-full-drag="true"]')
        if (!el) throw new Error('full-res drag image not mounted')
        return el
      })
      expect(fullCardImg).toHaveAttribute('src', '/api/gallery-media/1/file')
      fireEvent.load(fullCardImg)
      await waitFor(() =>
        expect(fullCardImg).toHaveAttribute('draggable', 'true')
      )
      expect(card).toHaveAttribute('draggable', 'false')
      expect(cardImg).toHaveAttribute('draggable', 'false')

      const gridData = new Map<string, string>()
      const gridTransfer = {
        effectAllowed: 'none',
        setData: vi.fn((type: string, value: string) => {
          gridData.set(type, value)
        }),
      }
      fireEvent.dragStart(fullCardImg, { dataTransfer: gridTransfer })
      expect(gridTransfer.effectAllowed).toBe('copyMove')
      expect(gridData.get('application/x-nai-card-id')).toBe('1')
      expect(gridData.get('text/uri-list')).toBe(expectedGridDragUrl)
      expect(gridData.get('text/plain')).toBe(expectedGridDragUrl)
      expect(gridData.get('text/html')).toBe(
        `<img src="${expectedGridDragUrl.replaceAll('&', '&amp;')}" alt="Moonlit Conservatory">`
      )
      expect(gridData.has('DownloadURL')).toBe(false)
      fireEvent.dragEnd(fullCardImg)

      // Leaving and re-entering the warmed card preserves the loaded original drag layer without unmounting.
      fireEvent.pointerLeave(card)
      fireEvent.pointerEnter(card)
      expect(
        card.querySelector('img[data-gallery-full-drag="true"]')
      ).toHaveAttribute('draggable', 'true')
      expect(cardImg).toHaveAttribute('draggable', 'false')

      // Second click opens lightbox.
      await user.click(card)
      const dialog = await screen.findByRole('dialog', {
        name: 'Artwork preview',
      })
      expect(document.documentElement.style.overflow).toBe('hidden')
      expect(document.body.style.overflow).toBe('hidden')
      expect(document.body.style.overscrollBehavior).toBe('none')
      expect(within(dialog).getByText('moyan')).toBeInTheDocument()
      expect(within(dialog).getByText('ciloranko')).toBeInTheDocument()
      expect(within(dialog).queryByText(/#/)).not.toBeInTheDocument()

      // Stepping to the next artwork keeps background scrolling locked.
      await user.keyboard('{ArrowRight}')
      expect(
        await within(dialog).findByText('Dawn Observatory')
      ).toBeInTheDocument()
      expect(document.documentElement.style.overflow).toBe('hidden')
      expect(document.body.style.overflow).toBe('hidden')
      await user.keyboard('{ArrowLeft}')
      expect(
        await within(dialog).findByText('Moonlit Conservatory')
      ).toBeInTheDocument()

      // Lightbox keeps images non-draggable until the full-resolution image loads,
      // then enables original-file dragging with DownloadURL without triggering upload overlay.
      const dialogImgs = dialog.querySelectorAll('img')
      expect(dialogImgs.length).toBeGreaterThan(0)
      for (const img of dialogImgs) {
        expect(img).toHaveAttribute('draggable', 'false')
      }
      const fullImg = within(dialog).getByRole('img', {
        name: 'Moonlit Conservatory',
      })
      fireEvent.load(fullImg)
      await waitFor(() =>
        expect(fullImg).toHaveAttribute('draggable', 'true')
      )
      const transferred = new Map<string, string>()
      const dragTransfer = {
        effectAllowed: 'none',
        setData: vi.fn((type: string, value: string) => {
          transferred.set(type, value)
        }),
      }
      const expectedAbsDragUrl = `${window.location.origin}/api/gallery-media/1/file?exp=9999999999&sig=fresh1&mode=drag`
      await waitFor(() => {
        transferred.clear()
        fireEvent.dragStart(fullImg, { dataTransfer: dragTransfer })
        expect(transferred.get('text/uri-list')).toBe(expectedAbsDragUrl)
      })
      expect(dragTransfer.effectAllowed).toBe('copy')
      expect(transferred.get('text/plain')).toBe(expectedAbsDragUrl)
      expect(transferred.get('text/html')).toBe(
        `<img src="${expectedAbsDragUrl.replaceAll('&', '&amp;')}" alt="Moonlit Conservatory">`
      )
      expect(transferred.has('DownloadURL')).toBe(false)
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

      // Toggle Blur R18 persists to localStorage and closing lightbox restores background scroll.
      await user.keyboard('{Escape}')
      await waitFor(() =>
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      )
      expect(document.documentElement.style.overflow).toBe('')
      expect(document.body.style.overflow).toBe('')
      expect(document.body.style.overscrollBehavior).toBe('')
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

  it('renders the mandatory Discord login wall with random showcase tiles when unauthenticated', async () => {
    const requestedUrls: string[] = []
    vi.spyOn(api, 'get').mockImplementation((url: string) => {
      requestedUrls.push(url)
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
      if (url === '/api/gallery/showcase') {
        return Promise.resolve({
          data: {
            success: true,
            data: {
              items: [
                {
                  id: 1,
                  thumb_url: '/api/gallery-media/1/thumb?exp=9999999999&sig=abc&mode=showcase',
                  width: 832,
                  height: 1216,
                },
              ],
            },
          },
        })
      }
      if (url === '/api/gallery/auth/discord/start') {
        return Promise.resolve({
          data: {
            success: true,
            data: { url: 'https://discord.com/oauth2/authorize?state=test' },
          },
        })
      }
      return Promise.reject(new Error(`unexpected GET ${url}`))
    })

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    render(
      <QueryClientProvider client={client}>
        <ThemeProvider>
          <GalleryPage />
        </ThemeProvider>
      </QueryClientProvider>
    )

    expect(
      await screen.findByRole('button', { name: 'Sign in with Discord' })
    ).toBeInTheDocument()
    expect(screen.getByText('moyan.ink')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Upload' })).not.toBeInTheDocument()
    await waitFor(() =>
      expect(requestedUrls).toContain('/api/gallery/showcase')
    )
    expect(requestedUrls).not.toContain('/api/gallery/artworks')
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
      if (url === '/api/gallery/artworks/1') {
        return Promise.resolve({
          data: {
            success: true,
            data: {
              ...mockArtworks[0],
              drag_url:
                '/api/gallery-media/1/file?exp=9999999999&sig=fresh1&mode=drag',
            },
          },
        })
      }
      if (url === '/api/gallery/artworks/2') {
        return Promise.resolve({
          data: {
            success: true,
            data: {
              ...mockArtworks[1],
              drag_url:
                '/api/gallery-media/2/file?exp=9999999999&sig=fresh2&mode=drag',
            },
          },
        })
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

      // When scrolled down on desktop, the back-to-top button renders below the side scrollbar and scrolls smoothly to top.
      const prevScrollHeight = Object.getOwnPropertyDescriptor(
        document.documentElement,
        'scrollHeight'
      )
      const prevScrollY = Object.getOwnPropertyDescriptor(window, 'scrollY')
      Object.defineProperty(document.documentElement, 'scrollHeight', {
        configurable: true,
        value: 3000,
      })
      Object.defineProperty(window, 'scrollY', {
        configurable: true,
        value: 900,
      })
      fireEvent.scroll(window)
      const backToTopBtn = await screen.findByRole('button', {
        name: 'Back to top',
      })
      await user.click(backToTopBtn)
      expect(scrollToSpy).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' })
      if (prevScrollHeight) {
        Object.defineProperty(
          document.documentElement,
          'scrollHeight',
          prevScrollHeight
        )
      }
      if (prevScrollY) {
        Object.defineProperty(window, 'scrollY', prevScrollY)
      }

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

  it('queues uploads in the background so users can switch galleries before the first finishes', async () => {
    const createObjectURLSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:mock-preview')
    const revokeObjectURLSpy = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => {})
    const OriginalImage = window.Image
    class MockImage extends EventTarget {
      naturalWidth = 100
      naturalHeight = 100
      set src(_value: string) {
        queueMicrotask(() => this.dispatchEvent(new Event('load')))
      }
    }
    window.Image = MockImage as unknown as typeof window.Image

    const collections = [
      {
        id: 10,
        owner_id: 7,
        name: 'Alpha',
        description: '',
        visibility: 'public' as const,
        sort_order: 0,
        created_at: 100,
        updated_at: 100,
        count: 0,
        cover_url: '',
        cover_is_r18: false,
        author_name: 'moyan',
        editable: true,
      },
      {
        id: 20,
        owner_id: 7,
        name: 'Beta',
        description: '',
        visibility: 'public' as const,
        sort_order: 1,
        created_at: 100,
        updated_at: 100,
        count: 0,
        cover_url: '',
        cover_is_r18: false,
        author_name: 'moyan',
        editable: true,
      },
    ]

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
            data: { items: collections, counts: { all: 0, fav: 0, recent: 0 } },
          },
        })
      }
      if (url === '/api/gallery/artists') {
        return Promise.resolve({ data: { success: true, data: [] } })
      }
      if (url === '/api/gallery/artworks/1') {
        return Promise.resolve({
          data: {
            success: true,
            data: {
              ...mockArtworks[0],
              drag_url:
                '/api/gallery-media/1/file?exp=9999999999&sig=fresh1&mode=drag',
            },
          },
        })
      }
      if (url === '/api/gallery/artworks/2') {
        return Promise.resolve({
          data: {
            success: true,
            data: {
              ...mockArtworks[1],
              drag_url:
                '/api/gallery-media/2/file?exp=9999999999&sig=fresh2&mode=drag',
            },
          },
        })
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

    const postedGalleryIds: Array<string | null> = []
    const resolvers: Array<() => void> = []
    vi.spyOn(api, 'post').mockImplementation((url: string, body: unknown) => {
      if (url === '/api/gallery/artworks/upload') {
        const form = body as FormData
        postedGalleryIds.push((form.get('gallery_id') as string | null) ?? null)
        return new Promise((resolve) => {
          resolvers.push(() => {
            resolve({
              data: {
                success: true,
                data: {
                  results: [{ filename: 'img.png', status: 'created' }],
                },
              },
            })
          })
        })
      }
      return Promise.reject(new Error(`unexpected POST ${url}`))
    })

    try {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      })
      const user = userEvent.setup()
      const { container } = render(
        <QueryClientProvider client={client}>
          <ThemeProvider>
            <GalleryPage />
          </ThemeProvider>
        </QueryClientProvider>
      )

      // Switch to Alpha and queue first image upload.
      await user.click(await screen.findByRole('button', { name: /Alpha/ }))
      await user.click(screen.getByRole('button', { name: 'Upload' }))
      const fileInput1 = container.ownerDocument.querySelector(
        'input[type="file"][accept="image/png,image/jpeg,image/webp,image/gif"]'
      ) as HTMLInputElement
      const file1 = new File([new Uint8Array([137, 80, 78, 71])], 'a.png', {
        type: 'image/png',
      })
      fireEvent.change(fileInput1, { target: { files: [file1] } })
      await user.click(
        await screen.findByRole('button', { name: 'Add to queue (1)' })
      )

      // Dialog closes immediately and background queue shows Alpha uploading.
      await waitFor(() =>
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      )
      const queuePanel = await screen.findByRole('complementary', {
        name: 'Background upload queue',
      })
      expect(within(queuePanel).getByText('Alpha')).toBeInTheDocument()
      await waitFor(() => expect(postedGalleryIds).toEqual(['10']))

      // Switch to Beta immediately while Alpha is still in flight and queue second upload.
      await user.click(screen.getByRole('button', { name: /Beta/ }))
      await user.click(screen.getByRole('button', { name: 'Upload' }))
      const fileInput2 = container.ownerDocument.querySelector(
        'input[type="file"][accept="image/png,image/jpeg,image/webp,image/gif"]'
      ) as HTMLInputElement
      const file2 = new File([new Uint8Array([137, 80, 78, 71])], 'b.png', {
        type: 'image/png',
      })
      fireEvent.change(fileInput2, { target: { files: [file2] } })
      await user.click(
        await screen.findByRole('button', { name: 'Add to queue (1)' })
      )

      // Beta is queued behind Alpha (not sent concurrently).
      expect(within(queuePanel).getByText('Beta')).toBeInTheDocument()
      expect(within(queuePanel).getByText('Queued')).toBeInTheDocument()
      expect(postedGalleryIds).toEqual(['10'])

      // Completing Alpha automatically starts Beta.
      resolvers[0]?.()
      await waitFor(() => expect(postedGalleryIds).toEqual(['10', '20']))
      resolvers[1]?.()
      await waitFor(() =>
        expect(
          within(queuePanel).getByText('2 upload jobs finished')
        ).toBeInTheDocument()
      )
    } finally {
      window.Image = OriginalImage
      createObjectURLSpy.mockRestore()
      revokeObjectURLSpy.mockRestore()
    }
  })

  it('loads only the [P-1, P, P+1] sliding window on far jumps and keeps adjacent pages ready', async () => {
    const requestedPages: number[] = []
    const [firstMock] = mockArtworks
    if (!firstMock) throw new Error('missing mock artwork')

    const makePageItems = (page: number, count: number) =>
      Array.from({ length: count }, (_, idx) => {
        const id = (page - 1) * 60 + idx + 1
        return {
          ...firstMock,
          id,
          title: `Art ${id}`,
        }
      })

    const scrollToSpy = vi
      .spyOn(window, 'scrollTo')
      .mockImplementation(() => {})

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
              items: [],
              counts: { all: 1500, fav: 0, recent: 1500 },
            },
          },
        })
      }
      if (url === '/api/gallery/artists') {
        return Promise.resolve({ data: { success: true, data: [] } })
      }
      if (url === '/api/gallery/artworks/1') {
        return Promise.resolve({
          data: {
            success: true,
            data: {
              ...mockArtworks[0],
              drag_url:
                '/api/gallery-media/1/file?exp=9999999999&sig=fresh1&mode=drag',
            },
          },
        })
      }
      if (url === '/api/gallery/artworks/2') {
        return Promise.resolve({
          data: {
            success: true,
            data: {
              ...mockArtworks[1],
              drag_url:
                '/api/gallery-media/2/file?exp=9999999999&sig=fresh2&mode=drag',
            },
          },
        })
      }
      if (url.startsWith('/api/gallery/artworks')) {
        const parsed = new URL(url, 'http://localhost')
        const page = Number(parsed.searchParams.get('page') ?? '1')
        requestedPages.push(page)
        return Promise.resolve({
          data: {
            success: true,
            data: {
              items: makePageItems(page, 60),
              total: 1500,
              page,
              page_size: 60,
            },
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

    expect(await screen.findByLabelText('Art 1 (R18)')).toBeInTheDocument()
    requestedPages.length = 0

    // Far jump from page 1 -> page 20 fetches ONLY [19, 20, 21] (never pages 2..18).
    const input = await screen.findByRole('textbox', { name: 'Page number' })
    await user.click(input)
    await user.clear(input)
    await user.type(input, '20{Enter}')

    await waitFor(() => expect(requestedPages).toEqual([19, 20, 21]))
    expect(await screen.findByLabelText('Art 1081 (R18)')).toBeInTheDocument()
    expect(await screen.findByLabelText('Art 1141 (R18)')).toBeInTheDocument()
    expect(await screen.findByLabelText('Art 1201 (R18)')).toBeInTheDocument()
    expect(screen.queryByLabelText('Art 1 (R18)')).not.toBeInTheDocument()

    // Moving to page 19 reuses cached 19/20 and proactively prefetches page 18.
    requestedPages.length = 0
    await user.click(screen.getByRole('button', { name: 'Previous page' }))
    await waitFor(() =>
      expect(scrollToSpy).toHaveBeenCalledWith(
        expect.objectContaining({ behavior: 'smooth' })
      )
    )
    await waitFor(() => expect(requestedPages).toEqual([18]))

    // Back to top reuses cached page 1 (0 refetches for page 1) and scrolls smoothly to top.
    await user.click(screen.getByRole('button', { name: 'Back to top' }))
    await waitFor(() =>
      expect(scrollToSpy).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' })
    )
    expect(await screen.findByLabelText('Art 1 (R18)')).toBeInTheDocument()
    scrollToSpy.mockRestore()
  })

  it('manages blocked tags from the display menu, persists per user, and sends exclude params', async () => {
    const requestedExcludes: string[][] = []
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
            data: { items: [], counts: { all: 2, fav: 0, recent: 2 } },
          },
        })
      }
      if (url === '/api/gallery/artists') {
        return Promise.resolve({ data: { success: true, data: [] } })
      }
      if (url === '/api/gallery/artworks/1') {
        return Promise.resolve({
          data: {
            success: true,
            data: {
              ...mockArtworks[0],
              drag_url:
                '/api/gallery-media/1/file?exp=9999999999&sig=fresh1&mode=drag',
            },
          },
        })
      }
      if (url === '/api/gallery/artworks/2') {
        return Promise.resolve({
          data: {
            success: true,
            data: {
              ...mockArtworks[1],
              drag_url:
                '/api/gallery-media/2/file?exp=9999999999&sig=fresh2&mode=drag',
            },
          },
        })
      }
      if (url.startsWith('/api/gallery/artworks')) {
        const parsed = new URL(url, 'https://moyan.ink')
        requestedExcludes.push(parsed.searchParams.getAll('exclude'))
        return Promise.resolve({
          data: {
            success: true,
            data: { items: mockArtworks, total: 2, page: 1, page_size: 60 },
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

    expect(
      await screen.findByLabelText('Moonlit Conservatory (R18)')
    ).toBeInTheDocument()

    // Open display menu and launch Blocked tags dialog.
    await user.click(
      screen.getByRole('button', { name: 'More display options' })
    )
    await user.click(
      await screen.findByRole('menuitem', { name: 'Blocked tags' })
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Manage blocked tags',
    })
    expect(within(dialog).getByText('No blocked tags')).toBeInTheDocument()

    const input = within(dialog).getByLabelText('Blocked tags')
    await user.type(input, 'NSFW')
    await user.click(within(dialog).getByRole('button', { name: 'Add' }))
    expect(within(dialog).getByText('NSFW')).toBeInTheDocument()

    // Case-insensitive duplicate shows inline feedback without adding a second badge.
    await user.type(input, 'nsfw')
    await user.click(within(dialog).getByRole('button', { name: 'Add' }))
    expect(
      within(dialog).getByText('Tag is already blocked')
    ).toBeInTheDocument()

    // Paste multiple comma / fullwidth-comma / newline separated tags.
    await user.click(input)
    await user.paste('furry, gore，blood\n')
    expect(within(dialog).getByText('furry')).toBeInTheDocument()
    expect(within(dialog).getByText('gore')).toBeInTheDocument()
    expect(within(dialog).getByText('blood')).toBeInTheDocument()
    expect(within(dialog).getByText('4 blocked')).toBeInTheDocument()

    // Oversized pending input blocks saving until corrected.
    await user.type(input, 'x'.repeat(65))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(
      within(dialog).getByText('Tags must be 64 characters or fewer')
    ).toBeInTheDocument()
    expect(
      screen.getByRole('dialog', { name: 'Manage blocked tags' })
    ).toBeInTheDocument()

    await user.clear(input)
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    )

    expect(
      JSON.parse(
        window.localStorage.getItem('moyan_gallery_blocked_tags_v1:7') ?? '[]'
      )
    ).toEqual(['NSFW', 'furry', 'gore', 'blood'])
    await waitFor(() =>
      expect(requestedExcludes).toContainEqual([
        'NSFW',
        'furry',
        'gore',
        'blood',
      ])
    )

    // Display menu shows the active blocked tag count next to the item.
    await user.click(
      screen.getByRole('button', { name: 'More display options' })
    )
    const blockedMenuItem = await screen.findByRole('menuitem', {
      name: /Blocked tags/,
    })
    expect(within(blockedMenuItem).getByText('4')).toBeInTheDocument()

    // Canceling after Clear all keeps saved tags unchanged.
    await user.click(blockedMenuItem)
    const reopen1 = await screen.findByRole('dialog', {
      name: 'Manage blocked tags',
    })
    await user.click(within(reopen1).getByRole('button', { name: 'Clear all' }))
    expect(within(reopen1).getByText('No blocked tags')).toBeInTheDocument()
    await user.click(within(reopen1).getByRole('button', { name: 'Cancel' }))
    expect(
      JSON.parse(
        window.localStorage.getItem('moyan_gallery_blocked_tags_v1:7') ?? '[]'
      )
    ).toEqual(['NSFW', 'furry', 'gore', 'blood'])

    // Removing a single tag and saving updates both storage and query params.
    await user.click(
      screen.getByRole('button', { name: 'More display options' })
    )
    await user.click(
      await screen.findByRole('menuitem', { name: /Blocked tags/ })
    )
    const reopen2 = await screen.findByRole('dialog', {
      name: 'Manage blocked tags',
    })
    await user.click(
      within(reopen2).getByRole('button', { name: 'Remove gore' })
    )
    await user.click(within(reopen2).getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(
        JSON.parse(
          window.localStorage.getItem('moyan_gallery_blocked_tags_v1:7') ?? '[]'
        )
      ).toEqual(['NSFW', 'furry', 'blood'])
    )
    await waitFor(() =>
      expect(requestedExcludes).toContainEqual(['NSFW', 'furry', 'blood'])
    )

    // Clearing search filters must NOT erase blocked tags.
    const filterButton = screen.getAllByRole('button', { name: 'Filters' })[0]
    if (!filterButton) throw new Error('missing Filters button')
    await user.click(filterButton)
    await user.click(
      await screen.findByRole('button', { name: 'Clear filters' })
    )
    expect(
      JSON.parse(
        window.localStorage.getItem('moyan_gallery_blocked_tags_v1:7') ?? '[]'
      )
    ).toEqual(['NSFW', 'furry', 'blood'])
  })

  it('switches to Browser extension view without fetching artworks, hides search, and skips Ctrl+A selection', async () => {
    const user = userEvent.setup()
    const requestedUrls: string[] = []
    vi.spyOn(api, 'get').mockImplementation(async (url: string) => {
      requestedUrls.push(url)
      if (url === '/api/gallery/auth/me') {
        return {
          data: {
            success: true,
            data: {
              user: {
                id: 7,
                discord_id: '123456',
                username: 'moyan',
                display_name: 'Moyan',
                avatar_url: '',
                is_admin: false,
              },
              discord_available: true,
              turnstile_enabled: false,
              turnstile_site_key: '',
            },
          },
        }
      }
      if (url === '/api/gallery/quota') {
        return { data: { success: true, data: mockQuota } }
      }
      if (url === '/api/gallery/collections') {
        return {
          data: {
            success: true,
            data: { items: [], counts: { all: 2, fav: 0, recent: 1 } },
          },
        }
      }
      if (url === '/api/gallery/artists') {
        return { data: { success: true, data: [] } }
      }
      if (url === '/api/gallery/extension/meta') {
        return { data: { success: true, data: { available: false, targets: {} } } }
      }
      if (url === '/api/gallery/extension/tokens') {
        return { data: { success: true, data: { items: [], max_active: 5 } } }
      }
      return {
        data: {
          success: true,
          data: { items: mockArtworks, total: mockArtworks.length, page: 1, page_size: 60 },
        },
      }
    })

    render(
      <ThemeProvider>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <GalleryPage />
        </QueryClientProvider>
      </ThemeProvider>
    )

    await screen.findByLabelText(/Moonlit Conservatory/i)
    requestedUrls.length = 0

    await user.click(screen.getByRole('button', { name: 'Browser extension' }))
    expect(
      await screen.findByText('Extension packages are not published yet')
    ).toBeInTheDocument()
    expect(
      requestedUrls.some((u) => u.includes('scope=extension'))
    ).toBe(false)
    expect(screen.queryByRole('search')).not.toBeInTheDocument()
    expect(window.location.search).toContain('tab=extension')

    fireEvent.keyDown(window, { key: 'a', ctrlKey: true })
    expect(screen.queryByText(/selected/i)).not.toBeInTheDocument()
    window.history.replaceState(null, '', '/')
  })

  it('requires 200ms pointer stillness before showing hover inspector and treats window scroll as movement', async () => {
    vi.spyOn(api, 'get').mockImplementation(async (url: string) => {
      if (url === '/api/gallery/auth/me') {
        return {
          data: {
            success: true,
            data: {
              user: {
                id: 7,
                discord_id: '123456',
                username: 'moyan',
                display_name: 'Moyan',
                avatar_url: '',
                is_admin: false,
              },
              discord_available: true,
              turnstile_enabled: false,
              turnstile_site_key: '',
            },
          },
        }
      }
      if (url === '/api/gallery/quota') {
        return { data: { success: true, data: mockQuota } }
      }
      if (url === '/api/gallery/collections') {
        return {
          data: {
            success: true,
            data: { items: [], counts: { all: 2, fav: 0, recent: 1 } },
          },
        }
      }
      if (url === '/api/gallery/artists') {
        return { data: { success: true, data: [] } }
      }
      return {
        data: {
          success: true,
          data: {
            items: mockArtworks,
            total: mockArtworks.length,
            page: 1,
            page_size: 60,
          },
        },
      }
    })

    render(
      <ThemeProvider>
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <GalleryPage />
        </QueryClientProvider>
      </ThemeProvider>
    )

    const card = await screen.findByLabelText(/Moonlit Conservatory/i)
    const originalElementsFromPoint = document.elementsFromPoint
    document.elementsFromPoint = vi.fn(() => [card])

    vi.useFakeTimers()
    try {
      fireEvent.pointerMove(window, {
        clientX: 100,
        clientY: 120,
        pointerType: 'mouse',
      })
      fireEvent.pointerEnter(card, {
        clientX: 100,
        clientY: 120,
        pointerType: 'mouse',
      })

      act(() => {
        vi.advanceTimersByTime(199)
      })
      expect(screen.queryByLabelText('Image metadata')).not.toBeInTheDocument()

      // Moving the pointer resets the 200ms stillness countdown.
      fireEvent.pointerMove(window, {
        clientX: 112,
        clientY: 124,
        pointerType: 'mouse',
      })
      act(() => {
        vi.advanceTimersByTime(150)
      })
      expect(screen.queryByLabelText('Image metadata')).not.toBeInTheDocument()

      // Window scrolling also counts as movement and resets the countdown.
      fireEvent.scroll(window)
      act(() => {
        vi.advanceTimersByTime(150)
      })
      expect(screen.queryByLabelText('Image metadata')).not.toBeInTheDocument()

      // Remaining completely still for 200ms opens the inspector.
      act(() => {
        vi.advanceTimersByTime(50)
      })
      const inspector = screen.getByLabelText('Image metadata')
      expect(inspector).toBeInTheDocument()

      // Scrolling inside the popup itself keeps it open.
      fireEvent.scroll(inspector)
      expect(screen.getByLabelText('Image metadata')).toBeInTheDocument()

      // Scrolling the window hides the unpinned popup immediately.
      fireEvent.scroll(window)
      expect(screen.queryByLabelText('Image metadata')).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
      document.elementsFromPoint = originalElementsFromPoint
    }
  })
})
