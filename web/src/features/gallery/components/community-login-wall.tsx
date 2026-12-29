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

import { useQuery } from '@tanstack/react-query'
import { AlertCircle } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { DiscordIcon } from '@/components/discord-icon'
import { Turnstile } from '@/components/turnstile'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { useTheme } from '@/context/theme-provider'
import {
  PUBLIC_POOL_DISCORD_LABEL,
  PUBLIC_POOL_DISCORD_URL,
} from '@/features/public-pool/constants'

import {
  fetchGalleryAuthMe,
  fetchGalleryShowcase,
  galleryQueryKeys,
  startGalleryDiscordLogin,
  type GalleryShowcaseItem,
} from '../api'
import '../gallery.css'

const COLUMN_DURATIONS_SEC = [54, 68, 48, 62, 58, 72, 50, 66, 56, 70]
const TILES_PER_COLUMN = 6

export type CommunityReturnPath =
  | '/novelai/gallery'
  | '/novelai'
  | '/balance/llm'

interface MosaicTile extends GalleryShowcaseItem {
  slotKey: string
}

interface MosaicColumn {
  key: string
  dirClass: 'dir-up' | 'dir-down'
  duration: number
  delay: number
  tiles: MosaicTile[]
}

function buildMosaicColumns(
  items: GalleryShowcaseItem[],
  colCount: number
): MosaicColumn[] {
  if (items.length === 0) return []
  const columns: MosaicColumn[] = Array.from({ length: colCount }, (_, col) => ({
    key: `col-${colCount}-${col}`,
    dirClass: col % 2 === 0 ? 'dir-up' : 'dir-down',
    duration: COLUMN_DURATIONS_SEC[col % COLUMN_DURATIONS_SEC.length] ?? 60,
    delay: -((col * 9) % 40),
    tiles: [],
  }))
  const totalNeeded = colCount * TILES_PER_COLUMN
  for (let i = 0; i < totalNeeded; i += 1) {
    const item = items[i % items.length]
    if (!item) continue
    columns[i % colCount]?.tiles.push({
      ...item,
      slotKey: `tile-${item.id}-${Math.floor(i / items.length)}-${i % colCount}`,
    })
  }
  return columns
}

interface CommunityLoginWallProps {
  discordAvailable: boolean
  turnstileEnabled: boolean
  turnstileSiteKey: string
  signingIn: boolean
  errorMessage: string
  onStartLogin: (turnstileToken?: string) => void
}

export function CommunityLoginWall(props: CommunityLoginWallProps) {
  const { t } = useTranslation()
  const { setDefaultThemeOverride } = useTheme()
  const [turnstileToken, setTurnstileToken] = useState('')
  const [turnstileError, setTurnstileError] = useState(false)
  const [resetSignal, setResetSignal] = useState(0)
  const [colCount, setColCount] = useState(() => {
    if (typeof window === 'undefined') return 10
    if (window.innerWidth < 640) return 4
    if (window.innerWidth < 1080) return 7
    return 10
  })

  useEffect(() => {
    setDefaultThemeOverride('light')
    return () => setDefaultThemeOverride(null)
  }, [setDefaultThemeOverride])

  useEffect(() => {
    const onResize = () => {
      if (window.innerWidth < 640) {
        setColCount(4)
      } else if (window.innerWidth < 1080) {
        setColCount(7)
      } else {
        setColCount(10)
      }
    }
    window.addEventListener('resize', onResize, { passive: true })
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const showcaseQuery = useQuery({
    queryKey: ['gallery', 'showcase'],
    queryFn: () => fetchGalleryShowcase(60),
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
  })

  const columns = useMemo(
    () => buildMosaicColumns(showcaseQuery.data ?? [], colCount),
    [showcaseQuery.data, colCount]
  )

  const needsTurnstile = props.turnstileEnabled && !turnstileToken
  let displayError = props.errorMessage
  if (!displayError && turnstileError) {
    displayError = t('Verification failed to load. Please refresh and try again.')
  } else if (!displayError && !props.discordAvailable) {
    displayError = t('Discord sign-in is currently unavailable.')
  }

  return (
    <div className='gallery-shell bg-background text-foreground relative min-h-svh w-full overflow-hidden'>
      <div
        className='fixed inset-0 overflow-hidden bg-background'
        aria-hidden='true'
      >
        <div className='gal-login-stage'>
          {columns.map((col) => (
            <div
              key={col.key}
              className={`gal-login-col ${col.dirClass}`}
              style={{
                animationDuration: `${col.duration}s`,
                animationDelay: `${col.delay}s`,
              }}
            >
              {(['a', 'b'] as const).map((trackId) => (
                <div key={`${col.key}-${trackId}`} className='gal-login-track'>
                  {col.tiles.map((tile) => {
                    const ratio =
                      tile.width > 0 && tile.height > 0
                        ? `${tile.width} / ${tile.height}`
                        : '2 / 3'
                    return (
                      <div
                        key={`${trackId}-${tile.slotKey}`}
                        className='bg-muted/70 relative w-full overflow-hidden rounded-[4px]'
                        style={{ aspectRatio: ratio }}
                      >
                        <img
                          src={tile.thumb_url}
                          alt=''
                          decoding='async'
                          draggable={false}
                          className='block size-full object-cover select-none'
                        />
                      </div>
                    )
                  })}
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>

      <div className='gal-login-veil' aria-hidden='true' />

      <main className='fixed inset-0 z-20 grid place-items-center p-4'>
        <section
          className='gal-login-panel flex w-full max-w-[340px] flex-col items-center gap-6 rounded-2xl p-8 text-center'
          aria-labelledby='community-login-title'
        >
          <div className='flex flex-col items-center gap-3'>
            <span className='bg-foreground text-background flex size-10 items-center justify-center rounded-lg text-sm font-bold tracking-tight select-none caret-transparent'>
              M
            </span>
            <h1
              id='community-login-title'
              className='text-foreground text-lg font-semibold tracking-tight'
            >
              moyan.ink
            </h1>
          </div>

          {props.discordAvailable && props.turnstileEnabled ? (
            <Turnstile
              siteKey={props.turnstileSiteKey}
              onVerify={(token) => {
                setTurnstileError(false)
                setTurnstileToken(token)
              }}
              onExpire={() => setTurnstileToken('')}
              onError={() => {
                setTurnstileToken('')
                setTurnstileError(true)
                setResetSignal((prev) => prev + 1)
              }}
              resetSignal={resetSignal}
            />
          ) : null}

          {displayError ? (
            <Alert variant='destructive' className='w-full text-left'>
              <AlertCircle className='size-4' />
              <AlertDescription>{displayError}</AlertDescription>
            </Alert>
          ) : null}

          <Button
            type='button'
            className='h-10 w-full rounded-lg bg-[#4e5be6] px-4 text-sm font-medium text-white hover:bg-[#404cd4]'
            disabled={
              props.signingIn || !props.discordAvailable || needsTurnstile
            }
            onClick={() => props.onStartLogin(turnstileToken || undefined)}
          >
            <DiscordIcon className='size-4' />
            <span>
              {props.signingIn
                ? t('Redirecting to Discord...')
                : t('Sign in with Discord')}
            </span>
          </Button>

          <a
            href={PUBLIC_POOL_DISCORD_URL}
            target='_blank'
            rel='noopener noreferrer'
            className='text-muted-foreground hover:text-foreground text-xs underline underline-offset-4'
          >
            {PUBLIC_POOL_DISCORD_LABEL}
          </a>
        </section>
      </main>
    </div>
  )
}

interface CommunityAuthGateProps {
  returnTo: CommunityReturnPath
  children: ReactNode
}

export function CommunityAuthGate(props: CommunityAuthGateProps) {
  const { t } = useTranslation()
  const [signingIn, setSigningIn] = useState(false)
  const [errorMessage, setErrorMessage] = useState('')

  const authQuery = useQuery({
    queryKey: galleryQueryKeys.auth(),
    queryFn: fetchGalleryAuthMe,
  })

  useEffect(() => {
    if (typeof window === 'undefined' || !window.location.hash) return
    const params = new URLSearchParams(window.location.hash.replace(/^#/, ''))
    const errCode = params.get('auth_error')
    if (!errCode) return
    window.history.replaceState(
      null,
      '',
      window.location.pathname + window.location.search
    )
    setErrorMessage(t('Discord sign-in failed. Please try again.'))
  }, [t])

  const handleStartLogin = async (turnstileToken?: string) => {
    setSigningIn(true)
    setErrorMessage('')
    try {
      const url = await startGalleryDiscordLogin(turnstileToken, props.returnTo)
      const parsed = new URL(url, window.location.origin)
      if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost') {
        throw new Error('discord_error')
      }
      window.location.assign(parsed.toString())
    } catch {
      setErrorMessage(t('Discord sign-in failed. Please try again.'))
      setSigningIn(false)
    }
  }

  if (authQuery.isLoading) {
    return (
      <div className='bg-background min-h-svh w-full' aria-busy='true' />
    )
  }

  if (!authQuery.data?.user) {
    return (
      <CommunityLoginWall
        discordAvailable={authQuery.data?.discord_available ?? true}
        turnstileEnabled={authQuery.data?.turnstile_enabled ?? false}
        turnstileSiteKey={authQuery.data?.turnstile_site_key ?? ''}
        signingIn={signingIn}
        errorMessage={errorMessage}
        onStartLogin={(token) => void handleStartLogin(token)}
      />
    )
  }

  return props.children
}
