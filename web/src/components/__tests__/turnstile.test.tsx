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
import { render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { Turnstile } from '../turnstile'

describe('Turnstile', () => {
  beforeEach(() => {
    delete window.turnstile
    document.querySelector('#cf-turnstile')?.remove()
  })

  afterEach(() => {
    delete window.turnstile
    document.querySelector('#cf-turnstile')?.remove()
  })

  it('renders widget, forwards callbacks, resets on resetSignal increment, and removes on unmount', async () => {
    let capturedOptions: Record<string, unknown> = {}
    const renderMock = vi.fn(
      (_el: HTMLElement, options: Record<string, unknown>) => {
        capturedOptions = options
        return 'widget-1'
      }
    )
    const resetMock = vi.fn()
    const removeMock = vi.fn()
    window.turnstile = {
      render: renderMock,
      reset: resetMock,
      remove: removeMock,
    }

    const onVerify = vi.fn()
    const onExpire = vi.fn()
    const onError = vi.fn()

    const { rerender, unmount } = render(
      <Turnstile
        siteKey='site-key-1'
        onVerify={onVerify}
        onExpire={onExpire}
        onError={onError}
        resetSignal={0}
      />
    )

    await waitFor(() => expect(renderMock).toHaveBeenCalledTimes(1))
    ;(capturedOptions.callback as (token: string) => void)('tok-123')
    expect(onVerify).toHaveBeenCalledWith('tok-123')
    ;(capturedOptions['expired-callback'] as () => void)()
    expect(onExpire).toHaveBeenCalledTimes(1)
    ;(capturedOptions['error-callback'] as () => void)()
    expect(onError).toHaveBeenCalledTimes(1)

    rerender(
      <Turnstile
        siteKey='site-key-1'
        onVerify={onVerify}
        onExpire={onExpire}
        onError={onError}
        resetSignal={1}
      />
    )
    expect(resetMock).toHaveBeenCalledWith('widget-1')

    unmount()
    expect(removeMock).toHaveBeenCalledWith('widget-1')
  })

  it('shares one script tag across concurrent instances and invokes onError on script failure', async () => {
    const onErrorA = vi.fn()
    const onErrorB = vi.fn()

    render(<Turnstile siteKey='k1' onVerify={vi.fn()} onError={onErrorA} />)
    render(<Turnstile siteKey='k2' onVerify={vi.fn()} onError={onErrorB} />)

    const scripts = document.querySelectorAll('#cf-turnstile')
    expect(scripts).toHaveLength(1)

    scripts[0].dispatchEvent(new Event('error'))

    await waitFor(() => {
      expect(onErrorA).toHaveBeenCalledTimes(1)
      expect(onErrorB).toHaveBeenCalledTimes(1)
    })
    expect(document.querySelector('#cf-turnstile')).toBeNull()
  })
})
