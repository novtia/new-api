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
import { AlertCircle, CheckCircle2, Eye, EyeOff } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { CopyButton } from '@/components/copy-button'
import { DiscordIcon } from '@/components/discord-icon'
import { PasswordInput } from '@/components/password-input'
import { Turnstile } from '@/components/turnstile'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { toIntlLocale } from '@/i18n/languages'

import {
  PUBLIC_POOL_DISCORD_LABEL,
  PUBLIC_POOL_DISCORD_URL,
  SAVED_KEY_TTL_DAYS,
} from '../constants'
import {
  formatPoolCapUSD,
  formatPoolDateTime,
  maskApiKey,
} from '../lib/formatting'
import type { PublicKeyConfig, PublicPoolType, SavedKeyRecord } from '../types'

interface ApiKeyPanelProps {
  poolType: PublicPoolType
  config: PublicKeyConfig | null
  savedKey: SavedKeyRecord | null
  manualLookup: boolean
  withLogs: boolean
  querying: boolean
  queryError: string
  needVerify: boolean
  verifyResetSignal: number
  claimVisible: boolean
  claiming: boolean
  claimDisabled: boolean
  claimButtonText?: string
  claimingText?: string
  claimNotice: { kind: 'ok' | 'err'; text: string } | null
  claimResetSignal: number
  onWithLogsChange: (checked: boolean) => void
  onToggleManualLookup: (manual: boolean) => void
  onToggleRemember: (remember: boolean) => void
  onForgetSaved: () => void
  onRefreshSaved: () => void
  onQueryManual: (key: string) => void
  onVerifyUnlock: (token: string) => void
  onVerifyError: () => void
  onClaimToken: (token: string) => void
  onClaimTurnstileError: () => void
  onStartClaim: () => void
}

export function ApiKeyPanel(props: ApiKeyPanelProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [revealSaved, setRevealSaved] = useState(false)
  const [manualKey, setManualKey] = useState('')
  const [localInputError, setLocalInputError] = useState('')

  const showSaved = Boolean(props.savedKey && !props.manualLookup)
  const isNovelAI = props.poolType === 'novelai'

  const capDisplay = formatPoolCapUSD(props.config?.daily_cap_usd, locale)
  const capCount = props.config?.daily_cap_count ?? 0
  const capImages = props.config?.daily_cap_images ?? 0

  let metaText = 'Discord OAuth'
  let metaToneClass = 'text-muted-foreground'
  if (showSaved && props.savedKey) {
    let capPart = ''
    if (isNovelAI) {
      const savedImages = props.savedKey.capImages ?? 0
      if (savedImages > 0) {
        capPart = ` · ${t('Daily {{count}} images', { count: savedImages })}`
      }
    } else if ((props.savedKey.capUsd ?? 0) > 0) {
      capPart = ` · ${t('Daily {{cap}}', { cap: formatPoolCapUSD(props.savedKey.capUsd, locale) })}`
    }
    metaText = `${props.savedKey.name || t('Visitor')} · ${t('Claimed')}${capPart}`
    metaToneClass = 'text-success'
  } else if (props.savedKey) {
    metaText = t('Lookup another key')
  } else if (props.config && !props.config.available) {
    metaText =
      props.config.reason === 'no_pool'
        ? t('Pool exhausted')
        : t('Claiming closed')
    metaToneClass = 'text-destructive'
  }

  const novelAILimitParts: string[] = []
  if (capImages > 0) {
    novelAILimitParts.push(t('{{count}} images', { count: capImages }))
  }
  if (capCount > 0) {
    novelAILimitParts.push(t('{{count}} requests', { count: capCount }))
  }
  const novelAILimitSummary =
    novelAILimitParts.length > 0
      ? novelAILimitParts.join(' / ')
      : t('Unlimited')

  const rules = isNovelAI
    ? [
        t(
          'You must be a member of the community Discord server (account age >= 7 days).'
        ),
        t(
          'Keep NovelAI native endpoint paths and JSON payloads; only replace the base URL and Bearer key.'
        ),
        t(
          'Daily cap: {{limits}}, resets at 00:00 Asia/Shanghai, concurrency fixed at 1.',
          { limits: novelAILimitSummary }
        ),
        t(
          'Quota comes from the shared NovelAI image pool (Opus / Anlas) and pauses when exhausted. Do not resell or abuse.'
        ),
      ]
    : [
        t(
          'You must be a member of the community Discord server (account age >= 7 days).'
        ),
        t(
          'Daily cap: {{cap}}{{requests}}{{images}}, resets at 00:00 Asia/Shanghai. Burst traffic may be throttled.',
          {
            cap: capDisplay,
            requests:
              capCount > 0
                ? ` / ${t('{{count}} requests', { count: capCount })}`
                : '',
            images:
              capImages > 0
                ? ` / ${t('{{count}} images', { count: capImages })}`
                : '',
          }
        ),
        t(
          'Only 1 concurrent request is allowed per key. Wait for the previous request to finish before sending the next.'
        ),
        t(
          'Quota comes from a shared public pool and pauses when exhausted. Do not resell or abuse.'
        ),
      ]

  const handleManualSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const trimmed = manualKey.trim()
    if (!trimmed) {
      setLocalInputError(t('Please paste an API key first.'))
      return
    }
    if (!/^[\x21-\x7e]+$/.test(trimmed)) {
      setLocalInputError(
        t('Key contains spaces or invalid characters. Please copy it again.')
      )
      return
    }
    setLocalInputError('')
    setManualKey('')
    props.onQueryManual(trimmed)
  }

  let savedNotePrefix = t('Key claimed successfully.')
  if (props.savedKey?.fromSaved) {
    savedNotePrefix = t('Showing the key remembered on this browser.')
  } else if (props.savedKey?.existing) {
    savedNotePrefix = t(
      'You already claimed a key; this is your existing key.'
    )
  }

  const savedExpiryNote =
    props.savedKey?.persisted && props.savedKey.expires
      ? t('Saved on this device until {{date}}.', {
          date: formatPoolDateTime(Math.floor(props.savedKey.expires / 1000)).slice(
            0,
            10
          ),
        })
      : t(
          'Kept in memory for this session only. Enable remember below if this is a personal device.'
        )

  const displayError = localInputError || props.queryError

  let manualPlaceholder = props.savedKey
    ? t('Paste another sk-...')
    : t('Already have a key? Paste sk-...')
  if (isNovelAI) {
    manualPlaceholder = props.savedKey
      ? t('Paste another nai-... (or legacy sk-...)')
      : t('Already have a key? Paste nai-... (or legacy sk-...)')
  }

  return (
    <section className='space-y-4' aria-labelledby='public-pool-key-heading'>
      <div className='border-border flex items-baseline justify-between gap-3 border-b pb-2.5'>
        <h2
          id='public-pool-key-heading'
          className='flex items-baseline gap-2 text-sm font-semibold'
        >
          <span className='text-muted-foreground font-mono text-xs font-medium'>
            01
          </span>
          {t('API Key')}
        </h2>
        <span className={`text-right text-xs ${metaToneClass}`}>
          {metaText}
        </span>
      </div>

      {showSaved && props.savedKey ? (
        <div className='space-y-3'>
          <div className='flex flex-col gap-2 sm:flex-row'>
            <div className='border-input bg-muted/40 flex min-w-0 flex-1 items-center rounded-md border'>
              <code className='min-w-0 flex-1 truncate px-3 py-2 font-mono text-sm select-all'>
                {revealSaved
                  ? props.savedKey.key
                  : maskApiKey(props.savedKey.key)}
              </code>
              <Button
                type='button'
                variant='ghost'
                size='icon'
                className='size-9 shrink-0'
                onClick={() => setRevealSaved((prev) => !prev)}
                aria-label={revealSaved ? t('Hide key') : t('Show key')}
              >
                {revealSaved ? (
                  <EyeOff className='size-4' />
                ) : (
                  <Eye className='size-4' />
                )}
              </Button>
              <CopyButton
                value={props.savedKey.key}
                className='size-9'
                iconClassName='size-4'
                tooltip={t('Copy API Key')}
                aria-label={t('Copy API Key')}
              />
            </div>
            <Button
              type='button'
              disabled={props.querying}
              onClick={props.onRefreshSaved}
            >
              {props.querying ? t('Refreshing...') : t('Refresh quota')}
            </Button>
          </div>

          <div className='flex flex-wrap items-center justify-between gap-3 text-xs'>
            <div className='flex flex-wrap items-center gap-4'>
              <Label className='text-muted-foreground flex cursor-pointer items-center gap-2 font-normal'>
                <Checkbox
                  checked={props.withLogs}
                  onCheckedChange={(checked) =>
                    props.onWithLogsChange(Boolean(checked))
                  }
                />
                <span>{t('Include call logs and model summary')}</span>
              </Label>

              <Label className='text-muted-foreground flex cursor-pointer items-center gap-2 font-normal'>
                <Checkbox
                  checked={props.savedKey.persisted}
                  onCheckedChange={(checked) =>
                    props.onToggleRemember(Boolean(checked))
                  }
                />
                <span>
                  {t('Remember on this device ({{days}} days)', {
                    days: SAVED_KEY_TTL_DAYS,
                  })}
                </span>
              </Label>
            </div>

            <div className='flex items-center gap-3'>
              <Button
                type='button'
                variant='link'
                size='sm'
                className='h-auto p-0 text-xs'
                onClick={() => props.onToggleManualLookup(true)}
              >
                {t('Lookup another key')}
              </Button>
              <Button
                type='button'
                variant='link'
                size='sm'
                className='text-destructive h-auto p-0 text-xs'
                onClick={props.onForgetSaved}
              >
                {t('Clear from this device')}
              </Button>
            </div>
          </div>

          <p className='text-muted-foreground text-xs leading-relaxed'>
            {savedNotePrefix} {savedExpiryNote}{' '}
            {t(
              'You can recover it anytime with the same Discord account; clear it on shared computers.'
            )}
          </p>
        </div>
      ) : (
        <form onSubmit={handleManualSubmit} className='space-y-3' autoComplete='off'>
          <div className='flex flex-col gap-2 sm:flex-row'>
            <PasswordInput
              value={manualKey}
              onChange={(event) => {
                setManualKey(event.target.value)
                if (localInputError) setLocalInputError('')
              }}
              placeholder={manualPlaceholder}
              className='min-w-0 flex-1 font-mono'
              spellCheck={false}
              autoComplete='off'
              autoCapitalize='off'
              aria-label={t('API Key')}
            />
            <Button type='submit' disabled={props.querying}>
              {props.querying ? t('Querying...') : t('Query')}
            </Button>
          </div>

          <div className='flex flex-wrap items-center justify-between gap-3 text-xs'>
            <Label className='text-muted-foreground flex cursor-pointer items-center gap-2 font-normal'>
              <Checkbox
                checked={props.withLogs}
                onCheckedChange={(checked) =>
                  props.onWithLogsChange(Boolean(checked))
                }
              />
              <span>{t('Include call logs and model summary')}</span>
            </Label>

            {props.savedKey && (
              <Button
                type='button'
                variant='link'
                size='sm'
                className='h-auto p-0 text-xs'
                onClick={() => props.onToggleManualLookup(false)}
              >
                {t('Back to claimed key')}
              </Button>
            )}
          </div>

          <p className='text-muted-foreground text-xs leading-relaxed'>
            {t(
              'Manually pasted keys stay in memory only and are never written to URLs, local storage, or browser caches. The input clears on submit.'
            )}
          </p>
        </form>
      )}

      {displayError && (
        <Alert variant='destructive'>
          <AlertCircle className='size-4' />
          <AlertDescription>{displayError}</AlertDescription>
        </Alert>
      )}

      {props.needVerify && props.config?.turnstile_enabled && (
        <div className='border-border bg-muted/30 space-y-3 rounded-lg border border-dashed p-4'>
          <p className='text-muted-foreground text-xs'>
            {t(
              'Complete the verification below to automatically retry your query.'
            )}
          </p>
          <Turnstile
            siteKey={props.config.turnstile_site_key}
            onVerify={props.onVerifyUnlock}
            onError={props.onVerifyError}
            resetSignal={props.verifyResetSignal}
          />
        </div>
      )}

      {props.claimVisible && (
        <div className='border-border space-y-4 border-t pt-6'>
          <div className='flex items-center justify-between gap-2'>
            <h3 className='text-sm font-semibold'>
              {t('No key yet? Claim one for free')}
            </h3>
            <a
              href={PUBLIC_POOL_DISCORD_URL}
              target='_blank'
              rel='noopener noreferrer'
              className='text-primary text-xs underline underline-offset-4'
            >
              {PUBLIC_POOL_DISCORD_LABEL}
            </a>
          </div>

          <ul className='text-muted-foreground list-disc space-y-1.5 pl-5 text-xs leading-relaxed sm:text-sm'>
            {rules.map((rule) => (
              <li key={rule}>{rule}</li>
            ))}
          </ul>

          {props.config?.turnstile_enabled && (
            <Turnstile
              siteKey={props.config.turnstile_site_key}
              onVerify={props.onClaimToken}
              onExpire={() => props.onClaimToken('')}
              onError={props.onClaimTurnstileError}
              resetSignal={props.claimResetSignal}
            />
          )}

          <div>
            <Button
              type='button'
              className='bg-[#4e5be6] text-white hover:bg-[#404cd4]'
              disabled={props.claiming || props.claimDisabled}
              onClick={props.onStartClaim}
            >
              <DiscordIcon />
              <span>
                {props.claiming
                  ? (props.claimingText ?? t('Redirecting to Discord...'))
                  : (props.claimButtonText ??
                    t('Sign in with Discord & Claim'))}
              </span>
            </Button>
          </div>

          {props.claimNotice && (
            <Alert
              variant={
                props.claimNotice.kind === 'err' ? 'destructive' : 'default'
              }
            >
              {props.claimNotice.kind === 'ok' ? (
                <CheckCircle2 className='text-success size-4' />
              ) : (
                <AlertCircle className='size-4' />
              )}
              <AlertDescription>{props.claimNotice.text}</AlertDescription>
            </Alert>
          )}
        </div>
      )}
    </section>
  )
}
