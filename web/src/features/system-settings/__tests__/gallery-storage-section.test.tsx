import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { GalleryStorageSection } from '../integrations/gallery-storage-section'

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
    t: (key: string, opts?: Record<string, unknown>) => {
      if (!opts) return key
      return Object.entries(opts).reduce(
        (acc, [k, v]) => acc.replaceAll(`{{${k}}}`, String(v)),
        key
      )
    },
    i18n: { language: 'en', resolvedLanguage: 'en' },
  }),
}))

function renderWithClient() {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  })
  return render(
    <QueryClientProvider client={client}>
      <GalleryStorageSection />
    </QueryClientProvider>
  )
}

const sampleMounts = [
  {
    id: 'm-r2',
    name: 'Cloudflare R2',
    backend: 's3' as const,
    enabled: true,
    is_active: true,
    endpoint: 'https://example.r2.cloudflarestorage.com',
    region: 'auto',
    bucket: 'novelai',
    prefix: 'gallery',
    access_key_id: 'ak-r2',
    secret_configured: true,
    max_total_bytes: 100 * 1024 ** 3,
    updated_at: 100,
  },
  {
    id: 'm-b2',
    name: 'Backblaze B2',
    backend: 's3' as const,
    enabled: false,
    is_active: false,
    endpoint: 'https://s3.us-west-004.backblazeb2.com',
    region: 'us-west-004',
    bucket: 'backup-bucket',
    prefix: 'gallery',
    access_key_id: 'ak-b2',
    secret_configured: true,
    max_total_bytes: 10 * 1024 ** 3,
    updated_at: 100,
  },
  {
    id: 'local',
    name: 'Local Disk',
    backend: 'local' as const,
    enabled: true,
    is_active: false,
    secret_configured: false,
    max_total_bytes: 0,
    updated_at: 100,
  },
]

describe('GalleryStorageSection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    apiGetMock.mockResolvedValue({
      data: {
        success: true,
        message: '',
        data: {
          mounts: sampleMounts,
          active_mount_id: 'm-r2',
        },
      },
    })
    apiPostMock.mockResolvedValue({
      data: { success: true, message: '', data: { ok: true } },
    })
    apiPutMock.mockResolvedValue({
      data: { success: true, message: '', data: {} },
    })
    apiDeleteMock.mockResolvedValue({
      data: { success: true, message: '', data: {} },
    })
  })

  it('renders mount cards and switches active mount or toggles enabled state', async () => {
    const user = userEvent.setup()
    renderWithClient()

    expect(await screen.findByText('Cloudflare R2')).toBeInTheDocument()
    expect(screen.getByText('Backblaze B2')).toBeInTheDocument()
    expect(screen.getByText('Local Disk')).toBeInTheDocument()
    expect(screen.getByText('Active target')).toBeInTheDocument()
    expect(screen.getByText('Disabled')).toBeInTheDocument()

    await user.click(screen.getByRole('switch', { name: 'Toggle Backblaze B2' }))
    await waitFor(() => {
      expect(apiPostMock).toHaveBeenCalledWith(
        '/api/option/gallery_storage/mounts/m-b2/toggle',
        { enabled: true }
      )
    })

    const setActiveButtons = screen.getAllByRole('button', {
      name: 'Set active',
    })
    await user.click(setActiveButtons[0])
    await waitFor(() => {
      expect(apiPostMock).toHaveBeenCalledWith(
        '/api/option/gallery_storage/mounts/m-b2/activate'
      )
    })
  })

  it('shows warning when no mount is active and confirms before deleting an S3 mount', async () => {
    apiGetMock.mockResolvedValue({
      data: {
        success: true,
        message: '',
        data: {
          mounts: sampleMounts.map((m) => ({ ...m, is_active: false })),
          active_mount_id: '',
        },
      },
    })
    const user = userEvent.setup()
    renderWithClient()

    expect(
      await screen.findByText('No active storage mount')
    ).toBeInTheDocument()

    await user.click(
      screen.getByRole('button', { name: 'Delete Backblaze B2' })
    )
    expect(
      await screen.findByText('Remove storage mount?')
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Remove' }))
    await waitFor(() => {
      expect(apiDeleteMock).toHaveBeenCalledWith(
        '/api/option/gallery_storage/mounts/m-b2'
      )
    })
  })

  it('opens edit dialog preserving blank secret key on save', async () => {
    const user = userEvent.setup()
    renderWithClient()

    expect(await screen.findByText('Cloudflare R2')).toBeInTheDocument()
    const editButtons = screen.getAllByRole('button', { name: 'Edit' })
    await user.click(editButtons[0])

    expect(await screen.findByText('Edit storage mount')).toBeInTheDocument()
    const nameInput = screen.getByLabelText('Mount name')
    await user.clear(nameInput)
    await user.type(nameInput, 'R2 Primary')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => {
      expect(apiPutMock).toHaveBeenCalledWith(
        '/api/option/gallery_storage/mounts/m-r2',
        expect.objectContaining({
          name: 'R2 Primary',
          secret_key: '',
          endpoint: 'https://example.r2.cloudflarestorage.com',
          bucket: 'novelai',
        })
      )
    })
  })
})
