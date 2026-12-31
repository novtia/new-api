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
import { getRouteApi } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { SectionPageLayout } from '@/components/layout'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ROLE } from '@/lib/roles'
import { useAuthStore } from '@/stores/auth-store'

import { ApiKeysDialogs } from './components/api-keys-dialogs'
import { ApiKeysPrimaryButtons } from './components/api-keys-primary-buttons'
import { ApiKeysProvider } from './components/api-keys-provider'
import { ApiKeysTable } from './components/api-keys-table'
import { NovelAIUpstreamBalanceCard } from './components/novelai-upstream-balance-card'
import type { TokenKeyKind } from './types'

const route = getRouteApi('/_authenticated/keys/')

export function ApiKeys() {
  const { t } = useTranslation()
  const search = route.useSearch()
  const navigate = route.useNavigate()
  const userRole = useAuthStore((state) => state.auth.user?.role ?? 0)
  const isAdmin = userRole >= ROLE.ADMIN
  const activeKind: TokenKeyKind =
    search.kind === 'novelai' ? 'novelai' : 'llm'

  const handleKindChange = (value: string | number | null) => {
    const nextKind: TokenKeyKind = value === 'novelai' ? 'novelai' : 'llm'
    if (nextKind === activeKind) return
    navigate({
      search: (prev) => ({
        ...prev,
        kind: nextKind,
        page: 1,
        status: [],
        filter: '',
        token: '',
      }),
    })
  }

  return (
    <ApiKeysProvider activeKind={activeKind} onKeyKindChange={handleKindChange}>
      <SectionPageLayout fixedContent>
        <SectionPageLayout.Title>{t('API Keys')}</SectionPageLayout.Title>
        <SectionPageLayout.Actions>
          <ApiKeysPrimaryButtons />
        </SectionPageLayout.Actions>
        <SectionPageLayout.Content>
          <Tabs
            value={activeKind}
            onValueChange={handleKindChange}
            className='mb-4'
          >
            <TabsList>
              <TabsTrigger value='llm'>{t('LLM Keys')}</TabsTrigger>
              <TabsTrigger value='novelai'>{t('NovelAI Keys')}</TabsTrigger>
            </TabsList>
          </Tabs>
          {activeKind === 'novelai' && isAdmin ? (
            <NovelAIUpstreamBalanceCard />
          ) : null}
          <ApiKeysTable kind={activeKind} />
        </SectionPageLayout.Content>
      </SectionPageLayout>

      <ApiKeysDialogs />
    </ApiKeysProvider>
  )
}
