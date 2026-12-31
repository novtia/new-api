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
import type {
  PublicKeyConfig,
  PublicPoolType,
  RedeemPublicKeyResponse,
  TokenLogItem,
  TokenUsageData,
} from './types'

export class PublicPoolApiError extends Error {
  readonly code?: string
  readonly rateLimited: boolean
  readonly status?: number

  constructor(
    message: string,
    options?: { code?: string; rateLimited?: boolean; status?: number }
  ) {
    super(message)
    this.name = 'PublicPoolApiError'
    this.code = options?.code
    this.rateLimited = Boolean(options?.rateLimited)
    this.status = options?.status
  }
}

const ANONYMOUS_FETCH_OPTIONS: RequestInit = {
  cache: 'no-store',
  credentials: 'omit',
  referrerPolicy: 'no-referrer',
}

interface Envelope<T> {
  success?: boolean
  code?: string | boolean
  message?: string
  error?: { message?: string }
  data?: T
}

// Deduplicates single-use OAuth ticket redemption under React StrictMode double effects.
const inFlightTicketRedeems = new Map<
  string,
  Promise<RedeemPublicKeyResponse>
>()

async function readJsonSafe<T>(response: Response): Promise<Envelope<T> | null> {
  try {
    return (await response.json()) as Envelope<T>
  } catch {
    return null
  }
}

export async function fetchPublicKeyConfig(
  poolType: PublicPoolType,
  signal?: AbortSignal
): Promise<PublicKeyConfig | null> {
  const response = await fetch(
    `/api/public_key/config?type=${encodeURIComponent(poolType)}`,
    {
      ...ANONYMOUS_FETCH_OPTIONS,
      method: 'GET',
      signal,
    }
  )
  const body = await readJsonSafe<PublicKeyConfig>(response)
  if (!response.ok || !body?.success || !body.data) {
    return null
  }
  return body.data
}

function extractErrorCode<T>(
  body: Envelope<T> | null,
  fallback: string
): string {
  if (typeof body?.code === 'string' && body.code) return body.code
  if (typeof body?.message === 'string' && body.message) return body.message
  return fallback
}

export async function startDiscordPublicKeyClaim(
  poolType: PublicPoolType,
  turnstileToken?: string
): Promise<string> {
  const params = new URLSearchParams({ type: poolType })
  if (turnstileToken) {
    params.set('turnstile', turnstileToken)
  }
  const response = await fetch(
    `/api/public_key/discord/start?${params.toString()}`,
    {
      ...ANONYMOUS_FETCH_OPTIONS,
      method: 'GET',
    }
  )
  const body = await readJsonSafe<{ url?: string }>(response)
  if (body?.success && body.data?.url) {
    return body.data.url
  }
  const code = extractErrorCode(body, 'internal')
  throw new PublicPoolApiError(code, { code, status: response.status })
}

export async function claimPublicKeyWithSession(
  poolType: PublicPoolType,
  turnstileToken?: string
): Promise<RedeemPublicKeyResponse> {
  const query = turnstileToken
    ? `?turnstile=${encodeURIComponent(turnstileToken)}`
    : ''
  const response = await fetch(`/api/public_key/claim${query}`, {
    cache: 'no-store',
    credentials: 'same-origin',
    referrerPolicy: 'no-referrer',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pool_type: poolType }),
  })
  const body = await readJsonSafe<RedeemPublicKeyResponse>(response)
  if (response.ok && body?.success && body.data) {
    return body.data
  }
  const code = extractErrorCode(
    body,
    response.status === 401 ? 'unauthorized' : 'internal'
  )
  throw new PublicPoolApiError(code, { code, status: response.status })
}

export function redeemPublicKeyTicket(
  ticket: string
): Promise<RedeemPublicKeyResponse> {
  const existing = inFlightTicketRedeems.get(ticket)
  if (existing) return existing

  const promise = (async () => {
    const response = await fetch('/api/public_key/redeem', {
      ...ANONYMOUS_FETCH_OPTIONS,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticket }),
    })
    const body = await readJsonSafe<RedeemPublicKeyResponse>(response)
    if (body?.success && body.data) {
      return body.data
    }
    const code = extractErrorCode(body, 'state_invalid')
    throw new PublicPoolApiError(code, { code, status: response.status })
  })()

  inFlightTicketRedeems.set(ticket, promise)
  void promise.finally(() => {
    inFlightTicketRedeems.delete(ticket)
  })
  return promise
}

export async function unlockBalanceQueries(
  turnstileToken: string
): Promise<void> {
  const response = await fetch(
    `/api/public_key/unlock?turnstile=${encodeURIComponent(turnstileToken)}`,
    {
      ...ANONYMOUS_FETCH_OPTIONS,
      method: 'POST',
    }
  )
  const body = await readJsonSafe<unknown>(response)
  if (!response.ok || !body?.success) {
    throw new PublicPoolApiError(body?.message || 'turnstile_failed', {
      code: typeof body?.code === 'string' ? body.code : undefined,
      status: response.status,
    })
  }
}

async function fetchWithBearerKey<T>(
  path: string,
  apiKey: string,
  signal?: AbortSignal
): Promise<Envelope<T>> {
  const response = await fetch(path, {
    ...ANONYMOUS_FETCH_OPTIONS,
    method: 'GET',
    headers: { Authorization: `Bearer ${apiKey}` },
    signal,
  })
  const body = await readJsonSafe<T>(response)

  if (response.status === 429) {
    throw new PublicPoolApiError('rate_limited', {
      code: 'rate_limited',
      rateLimited: true,
      status: 429,
    })
  }
  if (response.status === 401 || response.status === 403) {
    const serverMessage = body?.error?.message || body?.message || ''
    throw new PublicPoolApiError(serverMessage || 'invalid_key', {
      code: serverMessage ? 'key_unavailable' : 'invalid_key',
      status: response.status,
    })
  }
  if (!response.ok) {
    throw new PublicPoolApiError(`HTTP ${response.status}`, {
      code: 'http_error',
      status: response.status,
    })
  }
  if (!body) {
    throw new PublicPoolApiError('invalid_response', {
      code: 'invalid_response',
    })
  }
  if (body.success === false) {
    throw new PublicPoolApiError(body.message || 'query_failed', {
      code: 'query_failed',
    })
  }
  return body
}

export async function fetchTokenUsage(
  apiKey: string,
  signal?: AbortSignal
): Promise<TokenUsageData> {
  const body = await fetchWithBearerKey<TokenUsageData>(
    '/api/usage/token/',
    apiKey,
    signal
  )
  return body.data ?? {}
}

export async function fetchTokenLogs(
  apiKey: string,
  signal?: AbortSignal
): Promise<TokenLogItem[]> {
  const body = await fetchWithBearerKey<TokenLogItem[]>(
    '/api/log/token',
    apiKey,
    signal
  )
  return Array.isArray(body.data) ? body.data : []
}
