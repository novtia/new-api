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

import { AlertCircle } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { DiscordIcon } from '@/components/discord-icon'
import { Turnstile } from '@/components/turnstile'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  PUBLIC_POOL_DISCORD_LABEL,
  PUBLIC_POOL_DISCORD_URL,
} from '@/features/public-pool/constants'

interface GalleryAuthDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  discordAvailable: boolean
  turnstileEnabled: boolean
  turnstileSiteKey: string
  signingIn: boolean
  errorMessage: string
  onStartLogin: (turnstileToken?: string) => void
}

export function GalleryAuthDialog(props: GalleryAuthDialogProps) {
  const { t } = useTranslation()
  const [turnstileToken, setTurnstileToken] = useState('')
  const [turnstileError, setTurnstileError] = useState(false)
  const [resetSignal, setResetSignal] = useState(0)

  const needsTurnstile = props.turnstileEnabled && !turnstileToken
  const displayError =
    props.errorMessage ||
    (turnstileError
      ? t('Verification failed to load. Please refresh and try again.')
      : '')

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) {
          setTurnstileToken('')
          setTurnstileError(false)
          setResetSignal((prev) => prev + 1)
        }
        props.onOpenChange(open)
      }}
      title={t('Sign in with Discord')}
      description={t(
        'Community Gallery uses your community Discord account, separate from New API accounts.'
      )}
      contentClassName='sm:max-w-md'
      contentHeight='auto'
    >
      <div className='space-y-4'>
        <div className='flex items-center justify-between gap-2 text-xs'>
          <span className='text-muted-foreground'>
            {t('Community requirements')}
          </span>
          <a
            href={PUBLIC_POOL_DISCORD_URL}
            target='_blank'
            rel='noopener noreferrer'
            className='text-primary underline underline-offset-4'
          >
            {PUBLIC_POOL_DISCORD_LABEL}
          </a>
        </div>

        <ul className='text-muted-foreground list-disc space-y-1.5 pl-5 text-xs leading-relaxed'>
          <li>
            {t(
              'You must be a member of the community Discord server (account age >= 7 days).'
            )}
          </li>
          <li>
            {t(
              'Each Discord account gets up to 1 GB of private gallery space; public artworks share remaining space.'
            )}
          </li>
          <li>
            {t(
              'Signing in does not claim or consume an API key from the public pool.'
            )}
          </li>
        </ul>

        {!props.discordAvailable ? (
          <Alert variant='destructive'>
            <AlertCircle className='size-4' />
            <AlertDescription>
              {t('Discord sign-in is currently unavailable.')}
            </AlertDescription>
          </Alert>
        ) : null}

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
            }}
            resetSignal={resetSignal}
          />
        ) : null}

        {displayError ? (
          <Alert variant='destructive'>
            <AlertCircle className='size-4' />
            <AlertDescription>{displayError}</AlertDescription>
          </Alert>
        ) : null}

        <Button
          type='button'
          className='w-full bg-[#4e5be6] text-white hover:bg-[#404cd4]'
          disabled={props.signingIn || !props.discordAvailable || needsTurnstile}
          onClick={() => props.onStartLogin(turnstileToken || undefined)}
        >
          <DiscordIcon />
          <span>
            {props.signingIn
              ? t('Redirecting to Discord...')
              : t('Continue with Discord')}
          </span>
        </Button>
      </div>
    </Dialog>
  )
}
