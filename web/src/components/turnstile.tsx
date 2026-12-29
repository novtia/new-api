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
import { useEffect, useRef } from 'react'

declare global {
  interface Window {
    turnstile?: {
      render: (
        element: HTMLElement,
        options: Record<string, unknown>
      ) => string | undefined
      reset?: (widgetId?: string) => void
      remove?: (widgetId: string) => void
    }
  }
}

const TURNSTILE_SCRIPT_ID = 'cf-turnstile'
const TURNSTILE_SCRIPT_SRC =
  'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'

let turnstileScriptPromise: Promise<boolean> | null = null

function loadTurnstileScript(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false)
  if (window.turnstile) return Promise.resolve(true)
  if (turnstileScriptPromise) return turnstileScriptPromise

  turnstileScriptPromise = new Promise<boolean>((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `#${TURNSTILE_SCRIPT_ID}`
    )

    const handleLoad = () => {
      resolve(Boolean(window.turnstile))
    }
    const handleError = () => {
      turnstileScriptPromise = null
      if (!existing) {
        script.remove()
      } else {
        existing.remove()
      }
      resolve(false)
    }

    if (existing) {
      if (window.turnstile) {
        resolve(true)
        return
      }
      existing.addEventListener('load', handleLoad, { once: true })
      existing.addEventListener('error', handleError, { once: true })
      return
    }

    const script = document.createElement('script')
    script.id = TURNSTILE_SCRIPT_ID
    script.src = TURNSTILE_SCRIPT_SRC
    script.async = true
    script.defer = true
    script.addEventListener('load', handleLoad, { once: true })
    script.addEventListener('error', handleError, { once: true })
    document.head.appendChild(script)
  })

  return turnstileScriptPromise
}

export interface TurnstileProps {
  siteKey: string
  onVerify: (token: string) => void
  onExpire?: () => void
  onError?: () => void
  /** Increment to reset the rendered widget without unmounting it. */
  resetSignal?: number
  className?: string
}

export function Turnstile(props: TurnstileProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const widgetIdRef = useRef<string | undefined>(undefined)
  const callbacksRef = useRef({
    onVerify: props.onVerify,
    onExpire: props.onExpire,
    onError: props.onError,
  })
  const initialResetSignalRef = useRef(props.resetSignal)

  useEffect(() => {
    callbacksRef.current = {
      onVerify: props.onVerify,
      onExpire: props.onExpire,
      onError: props.onError,
    }
  }, [props.onVerify, props.onExpire, props.onError])

  useEffect(() => {
    let active = true

    void loadTurnstileScript().then((loaded) => {
      if (!active || !containerRef.current) return
      if (!loaded || !window.turnstile) {
        callbacksRef.current.onError?.()
        return
      }
      try {
        widgetIdRef.current = window.turnstile.render(containerRef.current, {
          sitekey: props.siteKey,
          callback: (token: string) => callbacksRef.current.onVerify(token),
          'expired-callback': () => callbacksRef.current.onExpire?.(),
          'error-callback': () => callbacksRef.current.onError?.(),
        })
      } catch {
        callbacksRef.current.onError?.()
      }
    })

    return () => {
      active = false
      const widgetId = widgetIdRef.current
      widgetIdRef.current = undefined
      if (widgetId && window.turnstile?.remove) {
        try {
          window.turnstile.remove(widgetId)
        } catch {
          /* ignore teardown errors */
        }
      }
    }
  }, [props.siteKey])

  useEffect(() => {
    if (props.resetSignal === initialResetSignalRef.current) return
    if (props.resetSignal === undefined) return
    initialResetSignalRef.current = props.resetSignal
    if (widgetIdRef.current && window.turnstile?.reset) {
      try {
        window.turnstile.reset(widgetIdRef.current)
      } catch {
        /* ignore reset errors */
      }
    }
  }, [props.resetSignal])

  return <div ref={containerRef} className={props.className} />
}
