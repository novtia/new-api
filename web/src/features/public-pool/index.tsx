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
import { LogOut } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { MoyanPublicLayout } from '@/components/layout'
import { LoadingState } from '@/components/loading-state'
import { PageTransition } from '@/components/page-transition'
import { Turnstile } from '@/components/turnstile'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { useTheme } from '@/context/theme-provider'
import {
  fetchGalleryAuthMe,
  logoutGallery,
  startGalleryDiscordLogin,
} from '@/features/gallery/api'
import type { GalleryAuthUser } from '@/features/gallery/types'
import { useStatus } from '@/hooks/use-status'

import {
  claimPublicKeyWithSession,
  fetchPublicKeyConfig,
  fetchTokenLogs,
  fetchTokenUsage,
  PublicPoolApiError,
  redeemPublicKeyTicket,
  unlockBalanceQueries,
} from './api'
import { ApiKeyPanel } from './components/api-key-panel'
import { EndpointGuideRail } from './components/endpoint-guide-rail'
import { PoolHeader } from './components/pool-header'
import { SharedPoolSection } from './components/shared-pool-section'
import { TokenLogsSection } from './components/token-logs-section'
import { UsageReportSection } from './components/usage-report-section'
import {
  CLAIM_ERROR_KEYS,
  PUBLIC_POOL_DISCORD_NAME,
  PUBLIC_POOL_DISCORD_URL,
} from './constants'
import {
  clearSavedPoolKey,
  loadSavedPoolKey,
  savePoolKey,
} from './lib/storage'
import type {
  PublicKeyConfig,
  PublicPoolType,
  SavedKeyRecord,
  TokenLogItem,
  TokenUsageData,
} from './types'

interface PublicPoolPageProps {
  poolType: PublicPoolType
}

function readOAuthFragment(): { ticket: string; error: string } {
  if (typeof window === 'undefined') return { ticket: '', error: '' }
  const params = new URLSearchParams(window.location.hash.replace(/^#/, ''))
  const ticket = params.get('ticket') ?? ''
  const error = params.get('error') ?? ''
  if (ticket || error) {
    window.history.replaceState(
      null,
      '',
      `${window.location.pathname}${window.location.search}`
    )
  }
  return { ticket, error }
}

export function PublicPoolPage(props: PublicPoolPageProps) {
  const { t } = useTranslation()
  const { setDefaultThemeOverride } = useTheme()
  // Ensures shared /api/status currency & quota_per_unit settings are loaded.
  useStatus()

  const poolType = props.poolType

  useEffect(() => {
    if (poolType !== 'novelai') return
    setDefaultThemeOverride('light')
    return () => setDefaultThemeOverride(null)
  }, [poolType, setDefaultThemeOverride])
  const [config, setConfig] = useState<PublicKeyConfig | null>(null)
  const [authLoaded, setAuthLoaded] = useState(false)
  const [authUser, setAuthUser] = useState<GalleryAuthUser | null>(null)
  const [signingIn, setSigningIn] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const [loginToken, setLoginToken] = useState('')
  const [loginResetSignal, setLoginResetSignal] = useState(0)
  const [savedKey, setSavedKey] = useState<SavedKeyRecord | null>(null)
  const [manualLookup, setManualLookup] = useState(false)
  const [withLogs, setWithLogs] = useState(true)
  const [querying, setQuerying] = useState(false)
  const [queryError, setQueryError] = useState('')
  const [needVerify, setNeedVerify] = useState(false)
  const [verifyResetSignal, setVerifyResetSignal] = useState(0)

  const [claimVisible, setClaimVisible] = useState(false)
  const [claiming, setClaiming] = useState(false)
  const [claimDisabled, setClaimDisabled] = useState(false)
  const [claimToken, setClaimToken] = useState('')
  const [claimResetSignal, setClaimResetSignal] = useState(0)
  const [claimNotice, setClaimNotice] = useState<{
    kind: 'ok' | 'err'
    text: string
  } | null>(null)

  const [usage, setUsage] = useState<TokenUsageData | null>(null)
  const [logs, setLogs] = useState<TokenLogItem[] | null>(null)
  const [queriedAtSec, setQueriedAtSec] = useState(0)

  const pendingFragmentRef = useRef<{
    poolType: PublicPoolType
    ticket: string
    error: string
  } | null>(null)
  const pendingRetryRef = useRef<(() => void) | null>(null)
  const activePoolRef = useRef(poolType)
  const configRef = useRef<PublicKeyConfig | null>(null)
  activePoolRef.current = poolType
  configRef.current = config

  const resolveClaimErrorText = useCallback(
    (code: string) => {
      const key = CLAIM_ERROR_KEYS[code]
      return key
        ? t(key)
        : t('Claim failed ({{code}}).', { code })
    },
    [t]
  )

  const runQuery = useCallback(
    async (key: string, includeLogs: boolean, scrollToReport: boolean) => {
      setQuerying(true)
      setQueryError('')
      try {
        const usageData = await fetchTokenUsage(key)
        if (activePoolRef.current !== poolType) return
        let logsData: TokenLogItem[] | null = null
        if (includeLogs) {
          logsData = await fetchTokenLogs(key)
          if (activePoolRef.current !== poolType) return
        }
        setUsage(usageData)
        setLogs(logsData)
        setQueriedAtSec(Math.floor(Date.now() / 1000))
        if (scrollToReport) {
          window.requestAnimationFrame(() => {
            document
              .querySelector('#public-pool-report')
              ?.scrollIntoView({ behavior: 'smooth' })
          })
        }
      } catch (error) {
        if (activePoolRef.current !== poolType) return
        if (error instanceof PublicPoolApiError && error.rateLimited) {
          pendingRetryRef.current = () => {
            void runQuery(key, includeLogs, scrollToReport)
          }
          if (configRef.current?.turnstile_enabled) {
            setNeedVerify(true)
            setVerifyResetSignal((prev) => prev + 1)
            setQueryError(
              t('Too many queries. Complete the verification below to continue.')
            )
          } else {
            setQueryError(t('Too many queries. Please try again later.'))
          }
        } else {
          setUsage(null)
          setLogs(null)
          if (error instanceof PublicPoolApiError) {
            if (error.code === 'invalid_key') {
              setQueryError(
                t(
                  'Key is invalid or disabled. Please make sure you copied the full key.'
                )
              )
            } else if (error.code === 'key_unavailable') {
              setQueryError(
                t('Key unavailable: {{message}}', { message: error.message })
              )
            } else if (error.code === 'http_error') {
              setQueryError(
                t('Query failed ({{status}}).', { status: error.message })
              )
            } else if (error.code === 'invalid_response') {
              setQueryError(t('Server returned an unreadable response.'))
            } else {
              setQueryError(error.message || t('Query failed.'))
            }
          } else {
            setQueryError(t('Network error. Please try again later.'))
          }
        }
      } finally {
        if (activePoolRef.current === poolType) {
          setQuerying(false)
        }
      }
    },
    [poolType, t]
  )

  useEffect(() => {
    const controller = new AbortController()
    let cancelled = false

    setConfig(null)
    setAuthLoaded(false)
    setAuthUser(null)
    setSigningIn(false)
    setLoginToken('')
    setSavedKey(null)
    setManualLookup(false)
    setQueryError('')
    setNeedVerify(false)
    setClaimVisible(false)
    setClaimDisabled(false)
    setClaimToken('')
    setClaimNotice(null)
    setUsage(null)
    setLogs(null)
    pendingRetryRef.current = null

    if (pendingFragmentRef.current?.poolType !== poolType) {
      pendingFragmentRef.current = { poolType, ...readOAuthFragment() }
    }
    const { ticket, error } = pendingFragmentRef.current

    const bootstrap = async () => {
      const [loadedConfig, authRes] = await Promise.all([
        fetchPublicKeyConfig(poolType, controller.signal).catch(() => null),
        fetchGalleryAuthMe().catch(() => null),
      ])
      if (cancelled) return
      configRef.current = loadedConfig
      setConfig(loadedConfig)
      setAuthUser(authRes?.user ?? null)
      setAuthLoaded(true)

      const existingSaved = !ticket && !error ? loadSavedPoolKey(poolType) : null
      if (existingSaved) {
        setSavedKey(existingSaved)
        setClaimVisible(false)
        void runQuery(existingSaved.key, true, false)
        return
      }

      if (!loadedConfig) return

      if (ticket || error) {
        setClaimVisible(true)
        if (ticket) {
          try {
            const redeemed = await redeemPublicKeyTicket(ticket)
            if (cancelled) return
            pendingFragmentRef.current = { poolType, ticket: '', error: '' }
            // Security-first default (Option B): keep newly claimed key in memory only.
            const record: SavedKeyRecord = {
              key: redeemed.key,
              name: redeemed.discord_name || '',
              capUsd: poolType === 'llm' ? (redeemed.daily_cap_usd ?? 0) : undefined,
              capImages: redeemed.daily_cap_images || 0,
              capCount: redeemed.daily_cap_count || 0,
              existing: redeemed.existing,
              fromSaved: false,
              persisted: false,
            }
            setSavedKey(record)
            setManualLookup(false)
            setClaimVisible(false)
            setClaimNotice(null)
            void runQuery(record.key, true, false)
            return
          } catch (redeemError) {
            if (cancelled) return
            pendingFragmentRef.current = { poolType, ticket: '', error: '' }
            const code =
              redeemError instanceof PublicPoolApiError && redeemError.code
                ? redeemError.code
                : 'state_invalid'
            setClaimNotice({ kind: 'err', text: resolveClaimErrorText(code) })
          }
        } else {
          pendingFragmentRef.current = { poolType, ticket: '', error: '' }
          setClaimNotice({ kind: 'err', text: resolveClaimErrorText(error) })
        }
      }

      if (!loadedConfig.available) {
        if (ticket || error || loadedConfig.reason === 'no_pool') {
          setClaimVisible(true)
          setClaimDisabled(true)
          if (!ticket && !error) {
            setClaimNotice({
              kind: 'err',
              text: resolveClaimErrorText(loadedConfig.reason || 'disabled'),
            })
          }
        }
        return
      }

      setClaimVisible(true)
    }

    void bootstrap()
    return () => {
      cancelled = true
      controller.abort()
    }
    // Intentionally scoped to poolType changes so switching /balance/llm <-> /novelai resets cleanly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [poolType])

  const handleToggleRemember = (remember: boolean) => {
    if (!savedKey) return
    if (remember) {
      const expires = savePoolKey(poolType, savedKey)
      setSavedKey({ ...savedKey, persisted: true, expires })
      return
    }
    clearSavedPoolKey(poolType)
    setSavedKey({ ...savedKey, persisted: false, expires: undefined })
  }

  const handleForgetSaved = () => {
    clearSavedPoolKey(poolType)
    setSavedKey(null)
    setManualLookup(false)
    setUsage(null)
    setLogs(null)
    setQueryError('')
    setClaimVisible(Boolean(config?.available))
  }

  const handleVerifyUnlock = async (token: string) => {
    try {
      await unlockBalanceQueries(token)
      setNeedVerify(false)
      setQueryError('')
      const retry = pendingRetryRef.current
      pendingRetryRef.current = null
      retry?.()
    } catch (error) {
      const reason =
        error instanceof PublicPoolApiError ? error.message : t('Please retry')
      setQueryError(
        t('Human verification failed: {{reason}}', { reason })
      )
      setVerifyResetSignal((prev) => prev + 1)
    }
  }

  const returnToPath = poolType === 'novelai' ? '/novelai' : '/balance/llm'

  const handleDiscordLogin = async () => {
    if (config?.turnstile_enabled && !loginToken) {
      setClaimNotice({
        kind: 'err',
        text: t('Please complete the verification above first.'),
      })
      return
    }
    setSigningIn(true)
    setClaimNotice(null)
    try {
      const url = await startGalleryDiscordLogin(
        config?.turnstile_enabled ? loginToken : undefined,
        returnToPath
      )
      window.location.href = url
    } catch {
      setClaimNotice({
        kind: 'err',
        text: t('Failed to start Discord login'),
      })
      setLoginToken('')
      setLoginResetSignal((prev) => prev + 1)
      setSigningIn(false)
    }
  }

  const handleSignOut = async () => {
    setSigningOut(true)
    try {
      await logoutGallery()
    } catch {
      // Clear local session state even if network call fails.
    } finally {
      clearSavedPoolKey(poolType)
      setAuthUser(null)
      setSavedKey(null)
      setUsage(null)
      setLogs(null)
      setManualLookup(false)
      setQueryError('')
      setClaimNotice(null)
      setClaimVisible(Boolean(config?.available))
      setSigningOut(false)
    }
  }

  const handleStartClaim = async () => {
    if (!authUser) {
      await handleDiscordLogin()
      return
    }
    if (config?.turnstile_enabled && !claimToken) {
      setClaimNotice({
        kind: 'err',
        text: t('Please complete the verification above first.'),
      })
      return
    }
    setClaiming(true)
    setClaimNotice(null)
    try {
      const redeemed = await claimPublicKeyWithSession(
        poolType,
        config?.turnstile_enabled ? claimToken : undefined
      )
      const record: SavedKeyRecord = {
        key: redeemed.key,
        name: redeemed.discord_name || authUser.display_name || '',
        capUsd: poolType === 'llm' ? (redeemed.daily_cap_usd ?? 0) : undefined,
        capImages: redeemed.daily_cap_images || 0,
        capCount: redeemed.daily_cap_count || 0,
        existing: redeemed.existing,
        fromSaved: false,
        persisted: false,
      }
      setSavedKey(record)
      setManualLookup(false)
      setClaimVisible(false)
      setClaimNotice(null)
      setClaimToken('')
      void runQuery(record.key, true, false)
    } catch (error) {
      if (error instanceof PublicPoolApiError && error.status === 401) {
        setAuthUser(null)
        setClaimNotice({
          kind: 'err',
          text: t('Please sign in with Discord first.'),
        })
      } else {
        const code =
          error instanceof PublicPoolApiError && error.code
            ? error.code
            : 'internal'
        setClaimNotice({ kind: 'err', text: resolveClaimErrorText(code) })
      }
      setClaimToken('')
      setClaimResetSignal((prev) => prev + 1)
    } finally {
      setClaiming(false)
    }
  }

  useEffect(() => {
    const prevTitle = document.title
    document.title =
      poolType === 'novelai' ? 'moyan.ink — NovelAI' : 'moyan.ink — LLM'
    return () => {
      document.title = prevTitle
    }
  }, [poolType])

  const showLoginGate = authLoaded && !authUser && !savedKey && !usage

  let mainContent = (
    <>
      {authUser && (
        <div className='border-border flex flex-wrap items-center justify-between gap-3 border-b pb-4'>
          <div className='flex min-w-0 items-center gap-2.5 text-sm'>
            <Avatar className='size-7'>
              {authUser.avatar_url && (
                <AvatarImage
                  src={authUser.avatar_url}
                  alt={authUser.display_name}
                />
              )}
              <AvatarFallback>
                {authUser.display_name.slice(0, 2).toUpperCase()}
              </AvatarFallback>
            </Avatar>
            <span className='truncate font-medium'>
              {authUser.display_name}
            </span>
          </div>
          <Button
            type='button'
            variant='outline'
            size='sm'
            disabled={signingOut}
            onClick={() => {
              void handleSignOut()
            }}
          >
            <LogOut className='size-3.5' aria-hidden='true' />
            {t('Sign out')}
          </Button>
        </div>
      )}

      <div className='grid grid-cols-1 gap-10 lg:grid-cols-[minmax(0,1.35fr)_minmax(300px,0.95fr)] lg:gap-12'>
        <div className='min-w-0 space-y-8'>
          <PoolHeader poolType={poolType} config={config} />
          <ApiKeyPanel
            poolType={poolType}
            config={config}
            savedKey={savedKey}
            manualLookup={manualLookup}
            withLogs={withLogs}
            querying={querying}
            queryError={queryError}
            needVerify={needVerify}
            verifyResetSignal={verifyResetSignal}
            claimVisible={claimVisible}
            claiming={claiming}
            claimDisabled={claimDisabled}
            claimButtonText={authUser ? t('Claim my key') : undefined}
            claimingText={authUser ? t('Loading...') : undefined}
            claimNotice={claimNotice}
            claimResetSignal={claimResetSignal}
            onWithLogsChange={setWithLogs}
            onToggleManualLookup={(manual) => {
              setManualLookup(manual)
              setQueryError('')
            }}
            onToggleRemember={handleToggleRemember}
            onForgetSaved={handleForgetSaved}
            onRefreshSaved={() => {
              if (savedKey) void runQuery(savedKey.key, withLogs, false)
            }}
            onQueryManual={(key) => {
              void runQuery(key, withLogs, true)
            }}
            onVerifyUnlock={(token) => {
              void handleVerifyUnlock(token)
            }}
            onVerifyError={() =>
              setQueryError(
                t(
                  'Failed to load human verification widget. Check your network and refresh.'
                )
              )
            }
            onClaimToken={setClaimToken}
            onClaimTurnstileError={() => {
              setClaimToken('')
              setClaimNotice({
                kind: 'err',
                text: t(
                  'Failed to load human verification widget. Check your network and refresh.'
                ),
              })
            }}
            onStartClaim={() => {
              void handleStartClaim()
            }}
          />
        </div>

        <div className='min-w-0'>
          <EndpointGuideRail poolType={poolType} />
        </div>
      </div>

      {usage && (
        <div className='space-y-8'>
          <UsageReportSection
            poolType={poolType}
            usage={usage}
            queriedAtSec={queriedAtSec}
          />
          {logs && (
            <TokenLogsSection
              poolType={poolType}
              logs={logs}
              hasPoolSession={Boolean(authUser)}
              refreshKey={queriedAtSec}
            />
          )}
        </div>
      )}

      {poolType === 'novelai' && authUser && <SharedPoolSection />}
    </>
  )
  if (!authLoaded) {
    mainContent = <LoadingState inline size='sm' message={t('Loading...')} />
  } else if (showLoginGate) {
    mainContent = (
      <div className='mx-auto max-w-2xl space-y-8'>
        <PoolHeader poolType={poolType} config={config} />
        <Card data-card-hover='false'>
          <CardContent className='space-y-5 pt-6 pb-6 text-center'>
            <div className='space-y-1.5'>
              <h2 className='text-base font-semibold'>
                {t('Please sign in with Discord first.')}
              </h2>
              <p className='text-muted-foreground text-xs leading-relaxed sm:text-sm'>
                {t(
                  'Community Gallery uses your odysseia Discord account, separate from New API accounts.'
                )}
              </p>
            </div>

            {config?.turnstile_enabled && (
              <div className='flex justify-center'>
                <Turnstile
                  siteKey={config.turnstile_site_key}
                  onVerify={setLoginToken}
                  onExpire={() => setLoginToken('')}
                  onError={() => {
                    setLoginToken('')
                    setClaimNotice({
                      kind: 'err',
                      text: t(
                        'Failed to load human verification widget. Check your network and refresh.'
                      ),
                    })
                  }}
                  resetSignal={loginResetSignal}
                />
              </div>
            )}

            <div className='flex justify-center'>
              <Button
                type='button'
                className='bg-[#4e5be6] text-white hover:bg-[#404cd4]'
                disabled={signingIn}
                onClick={() => {
                  void handleDiscordLogin()
                }}
              >
                {signingIn
                  ? t('Redirecting to Discord...')
                  : t('Sign in with Discord')}
              </Button>
            </div>

            {claimNotice && (
              <Alert
                variant={claimNotice.kind === 'err' ? 'destructive' : 'default'}
                className='text-left'
              >
                <AlertDescription>{claimNotice.text}</AlertDescription>
              </Alert>
            )}
          </CardContent>
        </Card>
      </div>
    )
  }

  return (
    <MoyanPublicLayout>
      <PageTransition className='mx-auto w-full max-w-[1200px] space-y-12 px-4 pt-20 pb-12 sm:px-6 lg:px-8'>
        {mainContent}

        <footer className='border-border text-muted-foreground flex flex-wrap items-center justify-between gap-4 border-t pt-6 text-xs'>
          <span>
            {t(
              'Usage costs follow current site pricing; call logs may lag by a few seconds.'
            )}
          </span>
          <div className='flex items-center gap-4'>
            <a
              href={PUBLIC_POOL_DISCORD_URL}
              target='_blank'
              rel='noopener noreferrer'
              className='hover:text-foreground underline underline-offset-4'
            >
              {PUBLIC_POOL_DISCORD_NAME}
            </a>
            <span>LLM / NovelAI</span>
          </div>
        </footer>
      </PageTransition>
    </MoyanPublicLayout>
  )
}
