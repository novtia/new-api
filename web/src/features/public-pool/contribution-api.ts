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
import { api } from '@/lib/api'
import { requireServerSuccess } from '@/lib/server-error-message'

import type {
  ContributionCreateInput,
  ContributionPolicyInput,
  MyContributionItem,
  NovelAIPoolRecentCall,
  SharedPoolSummary,
} from './contribution-types'

// Shared pool uses the Discord gallery session cookie; never trigger dashboard
// token refresh or /sign-in redirects on 401.
const poolReqConfig = {
  skipAuthRefresh: true,
  skipErrorHandler: true,
} as const

export const sharedPoolQueryKeys = {
  all: ['novelai-shared-pool'] as const,
  summary: () => [...sharedPoolQueryKeys.all, 'summary'] as const,
  mine: () => [...sharedPoolQueryKeys.all, 'mine'] as const,
  recentCalls: () => [...sharedPoolQueryKeys.all, 'recent-calls'] as const,
}

export async function fetchNovelAIPoolRecentCalls(): Promise<
  NovelAIPoolRecentCall[]
> {
  const res = await api.get('/api/novelai/pool/recent-calls', poolReqConfig)
  const payload = requireServerSuccess(res.data)
  const data = payload.data as { items?: NovelAIPoolRecentCall[] } | undefined
  return data?.items ?? []
}

export async function fetchSharedPoolSummary(): Promise<SharedPoolSummary> {
  const res = await api.get('/api/novelai/pool/summary', poolReqConfig)
  const payload = requireServerSuccess(res.data)
  return payload.data as SharedPoolSummary
}

export async function fetchMyContributions(): Promise<MyContributionItem[]> {
  const res = await api.get('/api/novelai/pool/mine', poolReqConfig)
  const payload = requireServerSuccess(res.data)
  const data = payload.data as { items?: MyContributionItem[] } | undefined
  return data?.items ?? []
}

export async function createContribution(
  input: ContributionCreateInput,
  turnstileToken?: string
): Promise<MyContributionItem> {
  const query = turnstileToken
    ? `?turnstile=${encodeURIComponent(turnstileToken)}`
    : ''
  const res = await api.post(
    `/api/novelai/pool/contributions${query}`,
    input,
    poolReqConfig
  )
  const payload = requireServerSuccess(res.data)
  return payload.data as MyContributionItem
}

export async function updateContribution(
  id: number,
  input: ContributionPolicyInput
): Promise<MyContributionItem> {
  const res = await api.patch(
    `/api/novelai/pool/contributions/${id}`,
    input,
    poolReqConfig
  )
  const payload = requireServerSuccess(res.data)
  return payload.data as MyContributionItem
}

export async function refreshContribution(
  id: number
): Promise<MyContributionItem> {
  const res = await api.post(
    `/api/novelai/pool/contributions/${id}/refresh`,
    undefined,
    poolReqConfig
  )
  const payload = requireServerSuccess(res.data)
  return payload.data as MyContributionItem
}

export async function resetContributionUsage(
  id: number
): Promise<MyContributionItem> {
  const res = await api.post(
    `/api/novelai/pool/contributions/${id}/reset-usage`,
    undefined,
    poolReqConfig
  )
  const payload = requireServerSuccess(res.data)
  return payload.data as MyContributionItem
}

export async function revokeContribution(id: number): Promise<void> {
  const res = await api.delete(
    `/api/novelai/pool/contributions/${id}`,
    poolReqConfig
  )
  requireServerSuccess(res.data)
}
