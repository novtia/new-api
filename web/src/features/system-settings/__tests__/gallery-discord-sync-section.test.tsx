import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { GalleryDiscordSyncSection } from '../integrations/gallery-discord-sync-section'

const apiGetMock = vi.fn()
const apiPostMock = vi.fn()
const apiPutMock = vi.fn()
const apiDeleteMock = vi.fn()

vi.mock('@/lib/api', () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...args),
    post: (...args: unknown[]) => apiPostMock(...args),
    put: (...args: unknown[]) => apiPutMock(...args),
    delete: (...args: unknown[]) => apiDeleteMock(...args),
  },
}))

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en', resolvedLanguage: 'en' },
  }),
}))

function renderSection() {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  })
  return render(
    <QueryClientProvider client={client}>
      <GalleryDiscordSyncSection />
    </QueryClientProvider>
  )
}

const initialPayload = {
  success: true,
  message: '',
  data: {
    config: {
      enabled: false,
      guild_id: '1587426707508437036',
      poll_interval_seconds: 60,
      collection_owner_discord_id: '',
      channels: [
        {
          channel_id: '1587426709886599254',
          collection_name: '',
          thread_as_collection: false,
          scan_threads: true,
          require_metadata: true,
          visibility: 'public',
          is_r18: null,
          dedup_scope: 'public',
        },
      ],
    },
    discord_bot_token_configured: false,
    bot_token_configured: false,
    status: {
      running: false,
      last_run_at: 0,
      last_success_at: 0,
      last_error: '',
      last_stats: {
        created: 0,
        dup: 0,
        skipped: 0,
        errors: 0,
        retryable_errors: 0,
      },
    },
  },
}

describe('GalleryDiscordSyncSection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    apiGetMock.mockResolvedValue({ data: initialPayload })
  })

  it('loads config from DB API and saves updated token and channel', async () => {
    apiPutMock.mockResolvedValue({
      data: {
        ...initialPayload,
        data: {
          ...initialPayload.data,
          discord_bot_token_configured: true,
          config: {
            ...initialPayload.data.config,
            enabled: true,
          },
        },
      },
    })

    const user = userEvent.setup()
    renderSection()

    await waitFor(() => {
      expect(screen.getByDisplayValue('1587426709886599254')).toBeTruthy()
    })

    await user.type(
      screen.getByLabelText('Discord Bot Token'),
      'my-discord-bot-secret'
    )
    await user.click(
      screen.getByRole('switch', { name: 'Enable background sync' })
    )
    await user.click(
      screen.getByRole('button', { name: 'Save Discord sync settings' })
    )

    await waitFor(() => {
      expect(apiPutMock).toHaveBeenCalledWith(
        '/api/option/gallery_discord',
        expect.objectContaining({
          enabled: true,
          guild_id: '1587426707508437036',
          discord_bot_token: 'my-discord-bot-secret',
        })
      )
    })
  })

  it('generates an external bot ingest token and displays it once for copying', async () => {
    apiPostMock.mockResolvedValue({
      data: {
        ...initialPayload,
        data: {
          ...initialPayload.data,
          bot_token_configured: true,
          token: 'generated-one-time-token-123456',
        },
      },
    })

    const user = userEvent.setup()
    renderSection()

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Generate token' })
      ).toBeTruthy()
    })
    await user.click(screen.getByRole('button', { name: 'Generate token' }))

    await waitFor(() => {
      expect(screen.getByText('generated-one-time-token-123456')).toBeTruthy()
    })
    expect(apiPostMock).toHaveBeenCalledWith(
      '/api/option/gallery_discord/bot_token/rotate'
    )
  })
})
