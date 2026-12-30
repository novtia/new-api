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

import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import dayjs from 'dayjs'
import { Download, KeyRound, Puzzle, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { z } from 'zod'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { CopyButton } from '@/components/copy-button'
import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Button, buttonVariants } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

import {
  createGalleryExtensionToken,
  fetchGalleryExtensionMeta,
  fetchGalleryExtensionTokens,
  galleryQueryKeys,
  revokeAllGalleryExtensionTokens,
  revokeGalleryExtensionToken,
} from '../api'
import { formatStorageBytes } from '../lib/format'
import type { GalleryExtensionToken } from '../types'

interface ExtensionPanelProps {
  onAuthError: (error: unknown) => void
}

interface TokenFormValues {
  name: string
}

function formatUnixDate(unixSec: number): string {
  if (!unixSec || unixSec <= 0) return '—'
  return dayjs(unixSec * 1000).format('YYYY-MM-DD HH:mm')
}

export function ExtensionPanel(props: ExtensionPanelProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const queryClient = useQueryClient()

  const [createdPlaintext, setCreatedPlaintext] = useState<string | null>(null)
  const [pendingRevoke, setPendingRevoke] =
    useState<GalleryExtensionToken | null>(null)
  const [confirmRevokeAll, setConfirmRevokeAll] = useState(false)

  const tokenSchema = useMemo(
    () =>
      z.object({
        name: z
          .string()
          .trim()
          .min(1, t('Token name is required'))
          .max(64, t('Token name must be at most 64 characters')),
      }),
    [t]
  )

  const form = useForm<TokenFormValues>({
    resolver: zodResolver(tokenSchema),
    defaultValues: { name: '' },
  })

  const metaQuery = useQuery({
    queryKey: galleryQueryKeys.extensionMeta(),
    queryFn: fetchGalleryExtensionMeta,
  })

  const tokensQuery = useQuery({
    queryKey: galleryQueryKeys.extensionTokens(),
    queryFn: fetchGalleryExtensionTokens,
  })

  const createMutation = useMutation({
    mutationFn: (name: string) => createGalleryExtensionToken(name),
    onSuccess: (res) => {
      setCreatedPlaintext(res.token)
      form.reset()
      void queryClient.invalidateQueries({
        queryKey: galleryQueryKeys.extensionTokens(),
      })
      toast.success(t('Extension token created'))
    },
    onError: (err) => props.onAuthError(err),
  })

  const revokeMutation = useMutation({
    mutationFn: (id: number) => revokeGalleryExtensionToken(id),
    onSuccess: () => {
      setPendingRevoke(null)
      void queryClient.invalidateQueries({
        queryKey: galleryQueryKeys.extensionTokens(),
      })
      toast.success(t('Extension token revoked'))
    },
    onError: (err) => props.onAuthError(err),
  })

  const revokeAllMutation = useMutation({
    mutationFn: () => revokeAllGalleryExtensionTokens(),
    onSuccess: () => {
      setConfirmRevokeAll(false)
      void queryClient.invalidateQueries({
        queryKey: galleryQueryKeys.extensionTokens(),
      })
      toast.success(t('All extension tokens revoked'))
    },
    onError: (err) => props.onAuthError(err),
  })

  const meta = metaQuery.data
  const chromium = meta?.targets?.chromium
  const firefox = meta?.targets?.firefox
  const tokens = tokensQuery.data?.items ?? []
  const maxActive = tokensQuery.data?.max_active ?? 5
  const atLimit = tokens.length >= maxActive

  const handleCreateSubmit = form.handleSubmit((values) => {
    createMutation.mutate(values.name.trim())
  })

  const maxFileLabel = meta?.limits?.max_file_bytes
    ? formatStorageBytes(meta.limits.max_file_bytes, locale)
    : '20 MB'
  const maxPixelsLabel = meta?.limits?.max_image_pixels
    ? `${formatNumber(meta.limits.max_image_pixels / 1_000_000, locale)} MP`
    : '40 MP'

  let packageSection: React.ReactNode
  if (metaQuery.isLoading) {
    packageSection = (
      <LoadingState inline size='sm' message={t('Checking packages...')} />
    )
  } else if (metaQuery.isError) {
    packageSection = (
      <ErrorState
        className='min-h-[140px]'
        title={t('Failed to load extension information')}
        onRetry={() => void metaQuery.refetch()}
      />
    )
  } else if (!meta?.available) {
    packageSection = (
      <EmptyState
        icon={Puzzle}
        className='min-h-[160px]'
        title={t('Extension packages are not published yet')}
        description={t(
          'Place built chromium.zip, firefox.xpi, and meta.json in GALLERY_EXTENSION_DIR to enable downloads.'
        )}
      />
    )
  } else {
    packageSection = (
      <div className='flex flex-wrap items-center gap-3 pt-1'>
        {chromium?.available && chromium.download_url ? (
          <a
            href={chromium.download_url}
            download
            className={cn(
              buttonVariants({ size: 'sm' }),
              'h-8 gap-1.5 rounded-lg bg-[var(--gal-accent)] px-3.5 text-xs font-semibold text-[var(--gal-accent-ink)] hover:opacity-90'
            )}
          >
            <Download className='size-3.5' aria-hidden='true' />
            <span>{t('Download Chromium (.zip)')}</span>
          </a>
        ) : (
          <Button
            type='button'
            size='sm'
            disabled
            className='h-8 gap-1.5 rounded-lg bg-[var(--gal-accent)] px-3.5 text-xs font-semibold text-[var(--gal-accent-ink)]'
          >
            <Download className='size-3.5' aria-hidden='true' />
            <span>{t('Download Chromium (.zip)')}</span>
          </Button>
        )}
        {firefox?.available && firefox.download_url ? (
          <a
            href={firefox.download_url}
            download
            className={cn(
              buttonVariants({ variant: 'outline', size: 'sm' }),
              'h-8 gap-1.5 rounded-lg border-[var(--gal-line-strong)] px-3.5 text-xs'
            )}
          >
            <Download className='size-3.5' aria-hidden='true' />
            <span>{t('Download Firefox (.xpi)')}</span>
          </a>
        ) : (
          <Button
            type='button'
            variant='outline'
            size='sm'
            disabled
            className='h-8 gap-1.5 rounded-lg border-[var(--gal-line-strong)] px-3.5 text-xs'
          >
            <Download className='size-3.5' aria-hidden='true' />
            <span>{t('Download Firefox (.xpi)')}</span>
          </Button>
        )}
        {firefox?.available && firefox.signed === false ? (
          <span className='text-[11.5px] text-[var(--gal-muted)]'>
            {t(
              'Firefox package is unsigned — use temporary loading in about:debugging until AMO signed.'
            )}
          </span>
        ) : null}
      </div>
    )
  }

  let tokenListSection: React.ReactNode
  if (tokensQuery.isLoading) {
    tokenListSection = (
      <LoadingState inline size='sm' message={t('Loading tokens...')} />
    )
  } else if (tokensQuery.isError) {
    tokenListSection = (
      <ErrorState
        className='min-h-[120px]'
        title={t('Failed to load extension tokens')}
        onRetry={() => void tokensQuery.refetch()}
      />
    )
  } else if (tokens.length === 0) {
    tokenListSection = (
      <p className='text-xs text-[var(--gal-muted)]'>
        {t('No active extension tokens yet.')}
      </p>
    )
  } else {
    tokenListSection = (
      <div className='divide-y divide-[var(--gal-line)] border-t border-[var(--gal-line)]'>
        {tokens.map((tok) => (
          <div
            key={tok.id}
            className='flex flex-wrap items-center justify-between gap-3 py-3 text-xs'
          >
            <div className='min-w-0 flex-1'>
              <div className='flex flex-wrap items-center gap-2'>
                <span className='font-medium text-[var(--gal-ink)]'>
                  {tok.name}
                </span>
                <code className='font-mono text-[11px] text-[var(--gal-muted)]'>
                  {tok.token_prefix}…
                </code>
              </div>
              <div className='mt-0.5 flex flex-wrap gap-x-4 gap-y-0.5 text-[11px] text-[var(--gal-muted)]'>
                <span>
                  {t('Created')}: {formatUnixDate(tok.created_at)}
                </span>
                <span>
                  {t('Last used')}:{' '}
                  {tok.last_used_at > 0
                    ? formatUnixDate(tok.last_used_at)
                    : t('Never')}
                </span>
                <span>
                  {t('Expires')}: {formatUnixDate(tok.expires_at)}
                </span>
              </div>
            </div>
            <Button
              type='button'
              variant='ghost'
              size='sm'
              className='h-7 gap-1 px-2 text-xs text-[var(--gal-r18)] hover:bg-[var(--gal-r18-soft)] hover:text-[var(--gal-r18)]'
              onClick={() => setPendingRevoke(tok)}
            >
              <Trash2 className='size-3.5' aria-hidden='true' />
              <span>{t('Revoke')}</span>
            </Button>
          </div>
        ))}
      </div>
    )
  }

  return (
    <section
      aria-label={t('Browser extension')}
      className='flex flex-col gap-8 pb-10 text-[var(--gal-ink)]'
    >
      <header className='flex flex-col gap-4 border-b border-[var(--gal-line)] pb-6'>
        <div className='flex flex-wrap items-baseline justify-between gap-3'>
          <div className='flex flex-wrap items-baseline gap-2.5'>
            <h1 className='text-lg font-semibold tracking-tight'>
              {t('Browser extension')}
            </h1>
            {meta?.available && meta.version ? (
              <span className='font-mono text-xs text-[var(--gal-muted)]'>
                v{meta.version}
                {chromium?.size_bytes
                  ? ` · ${formatStorageBytes(chromium.size_bytes, locale)}`
                  : ''}
              </span>
            ) : null}
          </div>
          {chromium?.sha256 ? (
            <div className='flex items-center gap-1.5 font-mono text-[11px] text-[var(--gal-muted)]'>
              <span className='max-w-[200px] truncate' title={chromium.sha256}>
                SHA-256: {chromium.sha256.slice(0, 16)}…
              </span>
              <CopyButton
                value={chromium.sha256}
                size='icon'
                className='size-6'
                iconClassName='size-3'
                tooltip={t('Copy SHA-256 checksum')}
                successTooltip={t('Copied!')}
                aria-label={t('Copy SHA-256 checksum')}
              />
            </div>
          ) : null}
        </div>

        <p className='max-w-2xl text-[13px] leading-relaxed text-[var(--gal-ink-2)]'>
          {t(
            'Hover NovelAI images on any webpage to inspect metadata and upload them directly to your gallery. Non-NovelAI images are silently ignored.'
          )}
        </p>

        {packageSection}
      </header>

      <section className='flex flex-col gap-4 border-b border-[var(--gal-line)] pb-6'>
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <div className='flex items-center gap-2'>
            <KeyRound
              className='size-4 text-[var(--gal-muted)]'
              aria-hidden='true'
            />
            <h2 className='text-sm font-semibold'>
              {t('Extension access tokens')}
            </h2>
            <span className='font-mono text-[11px] text-[var(--gal-muted)]'>
              {formatNumber(tokens.length, locale)} /{' '}
              {formatNumber(maxActive, locale)}
            </span>
          </div>
          {tokens.length > 1 ? (
            <Button
              type='button'
              variant='ghost'
              size='sm'
              className='h-7 text-xs text-[var(--gal-r18)] hover:bg-[var(--gal-r18-soft)] hover:text-[var(--gal-r18)]'
              onClick={() => setConfirmRevokeAll(true)}
            >
              {t('Revoke all')}
            </Button>
          ) : null}
        </div>

        <form
          onSubmit={handleCreateSubmit}
          className='flex max-w-lg flex-wrap items-start gap-2.5'
        >
          <div className='flex min-w-[220px] flex-1 flex-col gap-1'>
            <Input
              aria-label={t('Token name')}
              placeholder={t('Device or browser label (e.g. Home Chrome)')}
              maxLength={64}
              className='h-8 border-[var(--gal-line-strong)] bg-[var(--gal-pop)] text-xs'
              disabled={atLimit || createMutation.isPending}
              {...form.register('name')}
            />
            {form.formState.errors.name ? (
              <span className='text-xs text-[var(--gal-r18)]'>
                {form.formState.errors.name.message}
              </span>
            ) : null}
          </div>
          <Button
            type='submit'
            size='sm'
            className='h-8 rounded-lg bg-[var(--gal-accent)] px-4 text-xs font-semibold text-[var(--gal-accent-ink)] hover:opacity-90'
            disabled={atLimit || createMutation.isPending}
          >
            {createMutation.isPending ? t('Generating...') : t('Generate token')}
          </Button>
        </form>

        {createdPlaintext ? (
          <div
            role='status'
            className='flex flex-col gap-2 rounded-lg border border-[var(--gal-line-strong)] bg-[var(--gal-field)] px-3.5 py-3'
          >
            <div className='flex flex-wrap items-center justify-between gap-2'>
              <span className='text-xs font-medium text-[var(--gal-ink)]'>
                {t('Shown once — copy and save this token now.')}
              </span>
              <Button
                type='button'
                variant='ghost'
                size='sm'
                className='h-6 px-2 text-[11px] text-[var(--gal-muted)]'
                onClick={() => setCreatedPlaintext(null)}
              >
                {t('Dismiss')}
              </Button>
            </div>
            <div className='flex items-center gap-2'>
              <code className='min-w-0 flex-1 overflow-x-auto rounded bg-[var(--gal-pop)] px-2.5 py-1.5 font-mono text-xs text-[var(--gal-ink)]'>
                {createdPlaintext}
              </code>
              <CopyButton
                value={createdPlaintext}
                variant='outline'
                size='sm'
                className='h-8 px-2.5 text-xs'
                iconClassName='size-3.5'
                tooltip={t('Copy token')}
                successTooltip={t('Copied!')}
                aria-label={t('Copy token')}
              />
            </div>
          </div>
        ) : null}

        {tokenListSection}
      </section>

      <div className='grid gap-8 md:grid-cols-2'>
        <div className='flex flex-col gap-3'>
          <h2 className='text-xs font-semibold tracking-wider text-[var(--gal-muted)] uppercase'>
            {t('Installation')}
          </h2>
          <ol className='flex list-decimal flex-col gap-2.5 pl-4 text-[12.5px] leading-relaxed text-[var(--gal-ink-2)]'>
            <li>
              {t(
                'Download and unzip the Chromium package (browsers cannot load unpacked .zip directly).'
              )}
            </li>
            <li>
              <span className='inline-flex flex-wrap items-center gap-1.5 align-top'>
                <span>{t('Open')}</span>
                <code className='rounded bg-[var(--gal-field)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--gal-ink)]'>
                  chrome://extensions
                </code>
                <CopyButton
                  value='chrome://extensions'
                  size='icon'
                  className='size-5'
                  iconClassName='size-3'
                  tooltip={t('Copy URL')}
                  successTooltip={t('Copied!')}
                  aria-label={t('Copy chrome://extensions')}
                />
                <span>{t('or')}</span>
                <code className='rounded bg-[var(--gal-field)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--gal-ink)]'>
                  edge://extensions
                </code>
                <CopyButton
                  value='edge://extensions'
                  size='icon'
                  className='size-5'
                  iconClassName='size-3'
                  tooltip={t('Copy URL')}
                  successTooltip={t('Copied!')}
                  aria-label={t('Copy edge://extensions')}
                />
              </span>
            </li>
            <li>
              {t(
                'Enable Developer mode, click Load unpacked, and select the extracted folder. For unsigned Firefox builds, load via about:debugging.'
              )}
              <CopyButton
                value='about:debugging'
                size='icon'
                className='ml-1 inline-flex size-5 align-middle'
                iconClassName='size-3'
                tooltip={t('Copy URL')}
                successTooltip={t('Copied!')}
                aria-label={t('Copy about:debugging')}
              />
            </li>
            <li>
              {t(
                'Paste your mgext_ token in the extension popup, test connection, and refresh any already-open tabs.'
              )}
            </li>
          </ol>
        </div>

        <div className='flex flex-col gap-3'>
          <h2 className='text-xs font-semibold tracking-wider text-[var(--gal-muted)] uppercase'>
            {t('Specifications')}
          </h2>
          <dl className='divide-y divide-[var(--gal-line)] border-t border-[var(--gal-line)] text-[12px]'>
            <div className='flex items-baseline justify-between gap-4 py-2'>
              <dt className='text-[var(--gal-muted)]'>
                {t('Supported formats')}
              </dt>
              <dd className='text-right text-[var(--gal-ink)]'>
                PNG tEXt/iTXt/zTXt, Stealth Alpha/RGB, WebP EXIF
              </dd>
            </div>
            <div className='flex items-baseline justify-between gap-4 py-2'>
              <dt className='text-[var(--gal-muted)]'>{t('Auth scope')}</dt>
              <dd className='text-right text-[var(--gal-ink)]'>
                {t('Bearer mgext_ (check & upload only)')}
              </dd>
            </div>
            <div className='flex items-baseline justify-between gap-4 py-2'>
              <dt className='text-[var(--gal-muted)]'>{t('Token expiry')}</dt>
              <dd className='text-right text-[var(--gal-ink)]'>
                {t('90 days')}
              </dd>
            </div>
            <div className='flex items-baseline justify-between gap-4 py-2'>
              <dt className='text-[var(--gal-muted)]'>{t('Upload limits')}</dt>
              <dd className='text-right font-mono text-[11.5px] text-[var(--gal-ink)]'>
                {maxFileLabel} · {maxPixelsLabel}
              </dd>
            </div>
          </dl>
        </div>
      </div>

      <ConfirmDialog
        open={pendingRevoke != null}
        onOpenChange={(open) => {
          if (!open) setPendingRevoke(null)
        }}
        title={t('Revoke extension token')}
        desc={t(
          'Revoke "{{name}}"? Requests using this token will immediately return 401.',
          { name: pendingRevoke?.name ?? '' }
        )}
        destructive
        confirmText={t('Revoke')}
        isLoading={revokeMutation.isPending}
        handleConfirm={() => {
          if (pendingRevoke) revokeMutation.mutate(pendingRevoke.id)
        }}
      />

      <ConfirmDialog
        open={confirmRevokeAll}
        onOpenChange={setConfirmRevokeAll}
        title={t('Revoke all extension tokens')}
        desc={t(
          'Revoke all {{count}} active tokens? Connected browsers will need a new token.',
          { count: tokens.length }
        )}
        destructive
        confirmText={t('Revoke all')}
        isLoading={revokeAllMutation.isPending}
        handleConfirm={() => revokeAllMutation.mutate()}
      />
    </section>
  )
}
