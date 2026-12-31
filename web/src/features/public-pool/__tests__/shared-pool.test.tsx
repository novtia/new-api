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
import { AxiosError, AxiosHeaders } from 'axios'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import { SharedPoolSection } from '../components/shared-pool-section'

vi.mock('@/components/turnstile', () => ({
  Turnstile: (props: { onVerify: (token: string) => void }) => (
    <button
      type='button'
      onClick={() => props.onVerify('cf-turnstile-token')}
    >
      Verify Turnstile
    </button>
  ),
}))

describe('SharedPoolSection', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('renders summary KPIs, anonymous bucket without notes, and pending_reconcile status', async () => {
    vi.spyOn(api, 'get').mockImplementation(async (url) => {
      if (url === '/api/novelai/pool/summary') {
        return {
          data: {
            success: true,
            data: {
              master_key_configured: true,
              routing_mode: 'contributed_first',
              turnstile_enabled: false,
              turnstile_site_key: '',
              max_per_user: 5,
              online_keys: 2,
              idle_keys: 1,
              busy_keys: 1,
              daily_capped_keys: 0,
              pending_reconcile_keys: 0,
              exhausted_keys: 0,
              invalid_keys: 0,
              paused_keys: 0,
              total_available_usage_percent: 82.5,
              total_available_anlas: 300,
              total_served_requests: 12,
              total_served_images: 15,
              official_pool: {
                online_keys: 1,
                available_usage_percent: 75,
                available_anlas: 9000,
                has_opus: true,
                capabilities: ['Opus', 'V5', 'Anlas'],
                updated_at: 1798711200,
              },
              contributors: [
                {
                  id: 1,
                  display_name: 'Alice',
                  avatar_url: '',
                  display_status: 'idle',
                  note: 'Public Opus share',
                  allow_usage_quota: true,
                  share_all_usage: true,
                  allocated_usage_percent: 100,
                  used_usage_percent: 0,
                  available_usage_percent: 60,
                  allow_anlas: false,
                  allocated_anlas: 0,
                  used_anlas: 0,
                  available_anlas: 0,
                  allow_v5: true,
                  allow_img2img: false,
                  allow_references: false,
                  allow_upscale: false,
                  allow_encode_vibe: false,
                  max_pixels: 832 * 1216,
                  max_steps: 28,
                  max_samples: 1,
                  served_requests: 7,
                  served_images: 9,
                  is_owner: false,
                  capabilities: ['Opus', 'V5'],
                },
              ],
              anonymous_bucket: {
                key_count: 1,
                available_usage_percent: 22.5,
                available_anlas: 300,
                served_requests: 5,
                served_images: 6,
              },
            },
          },
        }
      }
      return {
        data: {
          success: true,
          data: {
            items: [
              {
                id: 9,
                key_hint: 'pst-••••9999',
                status: 'active',
                display_status: 'pending_reconcile',
                show_in_list: false,
                note: 'private-note',
                allow_usage_quota: true,
                share_all_usage: true,
                allocated_usage_percent: 100,
                used_usage_percent: 0,
                reserve_usage_percent: 10,
                allow_anlas: false,
                allow_purchased_anlas: false,
                allocated_anlas: 0,
                used_anlas: 0,
                reserve_anlas: 0,
                daily_usage_percent_cap: 0,
                daily_usage_percent_used: 0,
                daily_anlas_cap: 0,
                daily_anlas_used: 0,
                daily_image_cap: 0,
                daily_image_used: 0,
                daily_request_cap: 0,
                daily_request_used: 0,
                allow_v5: true,
                allow_img2img: false,
                allow_references: false,
                allow_upscale: false,
                allow_encode_vibe: false,
                max_pixels: 832 * 1216,
                max_steps: 28,
                max_samples: 1,
                upstream_tier: 3,
                upstream_active: true,
                upstream_fixed_anlas: 500,
                upstream_purchased_anlas: 0,
                upstream_usage_percent: 80,
                upstream_purchased_percent: 0,
                upstream_is_negative: false,
                pending_reconcile: true,
                last_synced_at: 0,
                last_error_code: '',
                served_requests: 2,
                served_images: 2,
              },
            ],
          },
        },
      }
    })

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={qc}>
        <SharedPoolSection />
      </QueryClientProvider>
    )

    expect(await screen.findByText('82.5%')).toBeInTheDocument()
    expect(screen.getByText('Official')).toBeInTheDocument()
    expect(screen.getByText('75%')).toBeInTheDocument()
    expect(screen.getByText('9,000')).toBeInTheDocument()
    expect(screen.getByText('Alice')).toBeInTheDocument()
    expect(screen.getByText('Anonymous contributors (1)')).toBeInTheDocument()
    expect(
      await screen.findByText(
        'Last balance sync failed; the next probe will reconcile usage before accepting new jobs.'
      )
    ).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('$')
  })

  it('validates pst- prefix, sends turnstile query param, and uses RiskAcknowledgementDialog checklist', async () => {
    vi.spyOn(api, 'get').mockImplementation(async (url) => {
      if (url === '/api/novelai/pool/summary') {
        return {
          data: {
            success: true,
            data: {
              master_key_configured: true,
              routing_mode: 'contributed_first',
              turnstile_enabled: true,
              turnstile_site_key: 'site-key',
              max_per_user: 5,
              online_keys: 0,
              idle_keys: 0,
              busy_keys: 0,
              daily_capped_keys: 0,
              pending_reconcile_keys: 0,
              exhausted_keys: 0,
              invalid_keys: 0,
              paused_keys: 0,
              total_available_usage_percent: 0,
              total_available_anlas: 0,
              total_served_requests: 0,
              total_served_images: 0,
              contributors: [],
            },
          },
        }
      }
      return { data: { success: true, data: { items: [] } } }
    })
    const postSpy = vi.spyOn(api, 'post').mockResolvedValue({
      data: { success: true, data: { id: 1 } },
    })

    const user = userEvent.setup()
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={qc}>
        <SharedPoolSection />
      </QueryClientProvider>
    )

    await user.click(
      await screen.findByRole('button', { name: 'Contribute my key' })
    )
    const tokenInput = screen.getByPlaceholderText('pst-...')
    await user.type(tokenInput, 'bad-password-value')
    await user.click(screen.getByRole('button', { name: 'Review & submit' }))
    expect(
      await screen.findByText(/Token must start with pst-/)
    ).toBeInTheDocument()

    await user.clear(tokenInput)
    await user.type(tokenInput, 'pst-good-token-12345')
    await user.click(screen.getByRole('button', { name: 'Verify Turnstile' }))
    await user.click(screen.getByRole('button', { name: 'Review & submit' }))

    const checkboxes = await screen.findAllByRole('checkbox')
    expect(checkboxes).toHaveLength(3)
    for (const cb of checkboxes) {
      await user.click(cb)
    }
    await user.click(
      screen.getByRole('button', { name: 'Confirm & contribute' })
    )

    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(
        '/api/novelai/pool/contributions?turnstile=cf-turnstile-token',
        expect.objectContaining({ api_key: 'pst-good-token-12345' }),
        expect.objectContaining({ skipAuthRefresh: true })
      )
    )
  })

  it('shows Discord sign-in prompt instead of error state on 401', async () => {
    const getSpy = vi.spyOn(api, 'get').mockRejectedValue(
      new AxiosError('Unauthorized', 'ERR_BAD_REQUEST', undefined, undefined, {
        status: 401,
        statusText: 'Unauthorized',
        headers: new AxiosHeaders(),
        config: { headers: new AxiosHeaders() },
        data: { success: false, message: 'Please sign in with Discord first.' },
      })
    )

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={qc}>
        <SharedPoolSection />
      </QueryClientProvider>
    )

    expect(
      await screen.findByText('Please sign in with Discord first.')
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Sign in with Discord' })
    ).toBeInTheDocument()
    expect(
      screen.queryByText('Failed to load shared pool')
    ).not.toBeInTheDocument()
    expect(getSpy).toHaveBeenCalledTimes(1)
  })
})
