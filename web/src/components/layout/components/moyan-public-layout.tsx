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

import LlmApiMono from '@lobehub/icons/es/LlmApi/components/Mono'
import NovelAIMono from '@lobehub/icons/es/NovelAI/components/Mono'
import { Images } from 'lucide-react'
import { useMemo, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import type { TopNavLink } from '../types'
import { PublicLayout } from './public-layout'

export interface MoyanPublicLayoutProps {
  children: ReactNode
  leftContent?: ReactNode
  scrolledCenterContent?: ReactNode
}

export function MoyanPublicLayout(props: MoyanPublicLayoutProps) {
  const { t } = useTranslation()

  const navLinks = useMemo<TopNavLink[]>(
    () => [
      { title: 'LLM', href: '/balance/llm', icon: <LlmApiMono size={16} /> },
      { title: 'NovelAI', href: '/novelai', icon: <NovelAIMono size={16} /> },
      {
        title: t('Gallery'),
        href: '/novelai/gallery',
        icon: <Images className='size-4' aria-hidden='true' />,
      },
    ],
    [t]
  )

  return (
    <PublicLayout
      showMainContainer={false}
      siteName='moyan.ink'
      logo={
        <span className='bg-foreground text-background flex size-7 items-center justify-center rounded-md text-xs font-bold tracking-tight select-none caret-transparent'>
          M
        </span>
      }
      navLinks={navLinks}
      showNotifications={false}
      showAuthButtons={false}
      headerProps={{
        homeUrl: '/novelai',
        showVersionBadge: false,
        leftContent: props.leftContent,
        scrolledCenterContent: props.scrolledCenterContent,
      }}
    >
      {props.children}
    </PublicLayout>
  )
}
