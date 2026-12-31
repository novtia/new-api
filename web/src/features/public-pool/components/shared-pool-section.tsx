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
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertCircle,
  LogIn,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
} from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { StatusBadge, type StatusVariant } from '@/components/status-badge'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import {
  isGalleryUnauthorizedError,
  startGalleryDiscordLogin,
} from '@/features/gallery/api'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { handleServerError } from '@/lib/handle-server-error'
import { cn } from '@/lib/utils'

import {
  fetchMyContributions,
  fetchSharedPoolSummary,
  refreshContribution,
  resetContributionUsage,
  revokeContribution,
  sharedPoolQueryKeys,
  updateContribution,
} from '../contribution-api'
import type {
  ContributionDisplayStatus,
  MyContributionItem,
} from '../contribution-types'
import { ContributeKeyDialog } from './contribute-key-dialog'

function statusMeta(
  status: ContributionDisplayStatus,
  t: (key: string) => string
): { label: string; variant: StatusVariant } {
  switch (status) {
    case 'idle':
      return { label: t('Idle'), variant: 'success' }
    case 'busy':
      return { label: t('Generating'), variant: 'info' }
    case 'paused':
      return { label: t('Paused'), variant: 'neutral' }
    case 'daily_capped':
      return { label: t('Daily cap reached'), variant: 'warning' }
    case 'reserve_reached':
      return { label: t('Reserve reached'), variant: 'warning' }
    case 'pending_reconcile':
      return { label: t('Pending reconcile'), variant: 'warning' }
    case 'cooldown':
      return { label: t('Cooldown'), variant: 'warning' }
    case 'exhausted':
      return { label: t('Exhausted'), variant: 'danger' }
    case 'invalid':
      return { label: t('Invalid'), variant: 'danger' }
    default:
      return { label: t('Revoked'), variant: 'neutral' }
  }
}

export function SharedPoolSection() {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const queryClient = useQueryClient()

  const [dialogOpen, setDialogOpen] = useState(false)
  const [signingIn, setSigningIn] = useState(false)
  const [editingItem, setEditingItem] = useState<MyContributionItem | null>(
    null
  )
  const [revokeTarget, setRevokeTarget] = useState<MyContributionItem | null>(
    null
  )

  const summaryQuery = useQuery({
    queryKey: sharedPoolQueryKeys.summary(),
    queryFn: fetchSharedPoolSummary,
    staleTime: 30 * 1000,
    refetchOnWindowFocus: false,
    retry: (failureCount, error) =>
      !isGalleryUnauthorizedError(error) && failureCount < 2,
    meta: { errorToast: false },
  })

  const mineQuery = useQuery({
    queryKey: sharedPoolQueryKeys.mine(),
    queryFn: fetchMyContributions,
    enabled: summaryQuery.isSuccess,
    staleTime: 30 * 1000,
    refetchOnWindowFocus: false,
    retry: (failureCount, error) =>
      !isGalleryUnauthorizedError(error) && failureCount < 2,
    meta: { errorToast: false },
  })

  const isUnauthorized =
    summaryQuery.isError && isGalleryUnauthorizedError(summaryQuery.error)

  const handleDiscordSignIn = async () => {
    setSigningIn(true)
    try {
      const url = await startGalleryDiscordLogin(undefined, '/novelai')
      window.location.href = url
    } catch (error) {
      handleServerError(error, t('Failed to start Discord login'))
      setSigningIn(false)
    }
  }

  const invalidatePool = () => {
    void queryClient.invalidateQueries({ queryKey: sharedPoolQueryKeys.all })
  }

  const refreshOneMutation = useMutation({
    mutationFn: (id: number) => refreshContribution(id),
    onSuccess: () => {
      toast.success(t('Upstream balance refreshed.'))
      invalidatePool()
    },
    onError: (err) => handleServerError(err, t('Refresh failed.')),
  })

  const togglePauseMutation = useMutation({
    mutationFn: (item: MyContributionItem) =>
      updateContribution(item.id, {
        status: item.status === 'paused' ? 'active' : 'paused',
      }),
    onSuccess: () => {
      toast.success(t('Contribution status updated.'))
      invalidatePool()
    },
    onError: (err) => handleServerError(err, t('Failed to update status.')),
  })

  const resetUsageMutation = useMutation({
    mutationFn: (id: number) => resetContributionUsage(id),
    onSuccess: () => {
      toast.success(t('Usage counters reset.'))
      invalidatePool()
    },
    onError: (err) => handleServerError(err, t('Failed to reset usage.')),
  })

  const revokeMutation = useMutation({
    mutationFn: (id: number) => revokeContribution(id),
    onSuccess: () => {
      toast.success(t('Contribution revoked and ciphertext cleared.'))
      setRevokeTarget(null)
      invalidatePool()
    },
    onError: (err) => handleServerError(err, t('Failed to revoke key.')),
  })

  const summary = summaryQuery.data
  const myItems = mineQuery.data ?? []

  let body: React.ReactNode
  if (summaryQuery.isLoading) {
    body = <LoadingState inline size='sm' message={t('Loading...')} />
  } else if (isUnauthorized) {
    body = (
      <EmptyState
        bordered
        className='min-h-0 py-8'
        icon={LogIn}
        title={t('Please sign in with Discord first.')}
        action={
          <Button
            type='button'
            size='sm'
            disabled={signingIn}
            onClick={() => void handleDiscordSignIn()}
          >
            <LogIn className='size-3.5' aria-hidden='true' />
            {signingIn
              ? t('Redirecting to Discord...')
              : t('Sign in with Discord')}
          </Button>
        }
      />
    )
  } else if (summaryQuery.isError || !summary) {
    body = (
      <ErrorState
        className='min-h-0 py-6'
        title={t('Failed to load shared pool')}
        onRetry={() => {
          void summaryQuery.refetch()
          void mineQuery.refetch()
        }}
      />
    )
  } else {
    const anon = summary.anonymous_bucket
    const official = summary.official_pool
    const hasOfficial = official != null && official.online_keys > 0
    const hasRoster =
      hasOfficial ||
      summary.contributors.length > 0 ||
      (anon != null && anon.key_count > 0)
    body = (
      <div className='space-y-6'>
        {!summary.master_key_configured && (
          <Alert>
            <AlertCircle className='size-4' />
            <AlertDescription>
              {t(
                'Shared pool encryption master key is not configured on the server. New key submissions are temporarily disabled.'
              )}
            </AlertDescription>
          </Alert>
        )}

        <div className='grid grid-cols-2 gap-4 lg:grid-cols-4'>
          <Card data-card-hover='false'>
            <CardContent className='space-y-1 pt-5 pb-5'>
              <div className='text-muted-foreground text-xs'>
                {t('Online keys')}
              </div>
              <div className='text-2xl font-semibold tabular-nums'>
                {formatNumber(summary.online_keys, locale)}
              </div>
              <div className='text-muted-foreground text-xs tabular-nums'>
                {t('{{idle}} idle · {{busy}} generating', {
                  idle: formatNumber(summary.idle_keys, locale),
                  busy: formatNumber(summary.busy_keys, locale),
                })}
                {(summary.queued_count ?? 0) > 0 && (
                  <>
                    {' · '}
                    {t('{{count}} queued', {
                      count: formatNumber(summary.queued_count ?? 0, locale),
                    })}
                  </>
                )}
              </div>
            </CardContent>
          </Card>

          <Card data-card-hover='false'>
            <CardContent className='space-y-1 pt-5 pb-5'>
              <div className='text-muted-foreground text-xs'>
                {t('Available Opus / V5 quota')}
              </div>
              <div className='text-2xl font-semibold tabular-nums'>
                {formatNumber(summary.total_available_usage_percent, locale)}%
              </div>
              <div className='text-muted-foreground text-xs'>
                {t('Sum above reserve floor')}
              </div>
            </CardContent>
          </Card>

          <Card data-card-hover='false'>
            <CardContent className='space-y-1 pt-5 pb-5'>
              <div className='text-muted-foreground text-xs'>
                {t('Available shared Anlas')}
              </div>
              <div className='text-2xl font-semibold tabular-nums'>
                {formatNumber(summary.total_available_anlas, locale)}
              </div>
              <div className='text-muted-foreground text-xs'>
                {t('Only keys with Anlas enabled')}
              </div>
            </CardContent>
          </Card>

          <Card data-card-hover='false'>
            <CardContent className='space-y-1 pt-5 pb-5'>
              <div className='text-muted-foreground text-xs'>
                {t('Served by shared pool')}
              </div>
              <div className='text-2xl font-semibold tabular-nums'>
                {formatNumber(summary.total_served_images, locale)}
              </div>
              <div className='text-muted-foreground text-xs tabular-nums'>
                {t('{{count}} requests total', {
                  count: formatNumber(summary.total_served_requests, locale),
                })}
              </div>
            </CardContent>
          </Card>
        </div>

        {myItems.length > 0 && (
          <div className='space-y-3'>
            <h3 className='text-sm font-semibold'>{t('My contributions')}</h3>
            <div className='grid gap-3 md:grid-cols-2'>
              {myItems.map((item) => {
                const meta = statusMeta(item.display_status, t)
                const usagePct =
                  item.upstream_usage_percent != null
                    ? `${formatNumber(item.upstream_usage_percent, locale)}%`
                    : '—'
                return (
                  <Card key={item.id} data-card-hover='false'>
                    <CardContent className='space-y-3 pt-4 pb-4 text-xs'>
                      <div className='flex items-start justify-between gap-2'>
                        <div className='min-w-0'>
                          <div className='font-mono font-medium'>
                            {item.key_hint}
                          </div>
                          <div className='text-muted-foreground tabular-nums'>
                            {t('Opus')}: {usagePct} · {t('Fixed Anlas')}:{' '}
                            {item.upstream_fixed_anlas != null
                              ? formatNumber(item.upstream_fixed_anlas, locale)
                              : '—'}{' '}
                            · {t('Purchased Anlas')}:{' '}
                            {item.upstream_purchased_anlas != null
                              ? formatNumber(
                                  item.upstream_purchased_anlas,
                                  locale
                                )
                              : '—'}
                          </div>
                        </div>
                        <StatusBadge
                          label={meta.label}
                          variant={meta.variant}
                          copyable={false}
                        />
                      </div>

                      {item.pending_reconcile && (
                        <p className='text-amber-600 dark:text-amber-400'>
                          {t(
                            'Last balance sync failed; the next probe will reconcile usage before accepting new jobs.'
                          )}
                        </p>
                      )}
                      {item.last_error_code && !item.pending_reconcile && (
                        <p className='text-destructive'>
                          {item.last_error_code}
                        </p>
                      )}

                      <div className='flex flex-wrap gap-2'>
                        <Button
                          type='button'
                          size='sm'
                          variant='outline'
                          onClick={() => {
                            setEditingItem(item)
                            setDialogOpen(true)
                          }}
                        >
                          {t('Edit policy')}
                        </Button>
                        <Button
                          type='button'
                          size='sm'
                          variant='outline'
                          disabled={refreshOneMutation.isPending}
                          onClick={() => refreshOneMutation.mutate(item.id)}
                        >
                          <RefreshCw className='size-3.5' aria-hidden='true' />
                          {t('Refresh')}
                        </Button>
                        <Button
                          type='button'
                          size='sm'
                          variant='outline'
                          disabled={togglePauseMutation.isPending}
                          onClick={() => togglePauseMutation.mutate(item)}
                        >
                          {item.status === 'paused' ? (
                            <Play className='size-3.5' aria-hidden='true' />
                          ) : (
                            <Pause className='size-3.5' aria-hidden='true' />
                          )}
                          {item.status === 'paused' ? t('Resume') : t('Pause')}
                        </Button>
                        <Button
                          type='button'
                          size='sm'
                          variant='outline'
                          disabled={resetUsageMutation.isPending}
                          onClick={() => resetUsageMutation.mutate(item.id)}
                        >
                          <RotateCcw className='size-3.5' aria-hidden='true' />
                          {t('Reset usage')}
                        </Button>
                        <Button
                          type='button'
                          size='sm'
                          variant='destructive'
                          onClick={() => setRevokeTarget(item)}
                        >
                          <Trash2 className='size-3.5' aria-hidden='true' />
                          {t('Revoke')}
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                )
              })}
            </div>
          </div>
        )}

        <div className='space-y-3'>
          <h3 className='text-sm font-semibold'>{t('Contributors')}</h3>
          {!hasRoster ? (
            <EmptyState
              bordered
              className='min-h-[140px]'
              title={t('No contributed keys yet')}
              description={t(
                'Share unused Opus / V5 quota with a revocable pst-... token.'
              )}
            />
          ) : (
            <div className='grid gap-3 md:grid-cols-2 lg:grid-cols-3'>
              {hasOfficial && official && (
                <Card data-card-hover='false'>
                  <CardContent className='space-y-3 pt-4 pb-4 text-xs'>
                    <div className='flex items-start justify-between gap-2'>
                      <div className='flex min-w-0 items-center gap-2'>
                        <span className='font-medium'>{t('Official')}</span>
                        <Badge variant='outline' className='tabular-nums'>
                          {official.online_keys > 1
                            ? `${t('Aggregated')} · ${formatNumber(official.online_keys, locale)}`
                            : formatNumber(official.online_keys, locale)}
                        </Badge>
                      </div>
                      <StatusBadge
                        label={t('Online')}
                        variant='success'
                        copyable={false}
                      />
                    </div>

                    {official.capabilities.length > 0 && (
                      <div className='flex flex-wrap gap-1'>
                        {official.capabilities.map((cap) => (
                          <Badge
                            key={cap}
                            variant='secondary'
                            className='text-[11px]'
                          >
                            {cap}
                          </Badge>
                        ))}
                      </div>
                    )}

                    {(official.allow_usage_quota ?? true) && (
                      <div className='space-y-1'>
                        <div className='flex justify-between tabular-nums'>
                          <span className='text-muted-foreground'>
                            {t('Opus / V5 available')}
                          </span>
                          <span>
                            {formatNumber(
                              official.available_usage_percent,
                              locale
                            )}
                            %
                          </span>
                        </div>
                        <Progress
                          value={Math.min(
                            100,
                            official.available_usage_percent
                          )}
                        />
                      </div>
                    )}

                    {(official.allow_anlas ?? true) && (
                      <div className='flex justify-between tabular-nums'>
                        <span className='text-muted-foreground'>
                          {t('Anlas available')}
                        </span>
                        <span className='font-medium'>
                          {formatNumber(official.available_anlas, locale)}
                        </span>
                      </div>
                    )}

                    {official.note && (
                      <p className='text-muted-foreground line-clamp-2'>
                        {official.note}
                      </p>
                    )}
                  </CardContent>
                </Card>
              )}

              {summary.contributors.map((item) => {
                const meta = statusMeta(item.display_status, t)
                const usageTotal = item.share_all_usage
                  ? 100
                  : item.allocated_usage_percent
                const usageProgress =
                  usageTotal > 0
                    ? Math.min(
                        100,
                        Math.round(
                          (item.available_usage_percent / usageTotal) * 100
                        )
                      )
                    : 0
                return (
                  <Card key={item.id} data-card-hover='false'>
                    <CardContent className='space-y-3 pt-4 pb-4 text-xs'>
                      <div className='flex items-start justify-between gap-2'>
                        <div className='flex min-w-0 items-center gap-2.5'>
                          <Avatar className='size-8'>
                            {item.avatar_url && (
                              <AvatarImage
                                src={item.avatar_url}
                                alt={item.display_name}
                              />
                            )}
                            <AvatarFallback>
                              {item.display_name.slice(0, 2).toUpperCase()}
                            </AvatarFallback>
                          </Avatar>
                          <div className='min-w-0'>
                            <div className='truncate font-medium'>
                              {item.display_name}
                            </div>
                            <div className='text-muted-foreground tabular-nums'>
                              {t('{{images}} img · {{reqs}} req', {
                                images: formatNumber(
                                  item.served_images,
                                  locale
                                ),
                                reqs: formatNumber(
                                  item.served_requests,
                                  locale
                                ),
                              })}
                            </div>
                          </div>
                        </div>
                        <StatusBadge
                          label={meta.label}
                          variant={meta.variant}
                          copyable={false}
                        />
                      </div>

                      <div className='flex flex-wrap gap-1'>
                        {item.capabilities.map((cap) => (
                          <Badge
                            key={cap}
                            variant='secondary'
                            className='text-[11px]'
                          >
                            {cap}
                          </Badge>
                        ))}
                      </div>

                      {item.allow_usage_quota && (
                        <div className='space-y-1'>
                          <div className='flex justify-between tabular-nums'>
                            <span className='text-muted-foreground'>
                              {t('Opus / V5 available')}
                            </span>
                            <span>
                              {formatNumber(
                                item.available_usage_percent,
                                locale
                              )}
                              %
                            </span>
                          </div>
                          <Progress value={usageProgress} />
                        </div>
                      )}

                      {item.allow_anlas && (
                        <div className='flex justify-between tabular-nums'>
                          <span className='text-muted-foreground'>
                            {t('Anlas available')}
                          </span>
                          <span className='font-medium'>
                            {formatNumber(item.available_anlas, locale)}
                          </span>
                        </div>
                      )}

                      {item.note && (
                        <p className='text-muted-foreground line-clamp-2'>
                          {item.note}
                        </p>
                      )}
                    </CardContent>
                  </Card>
                )
              })}

              {anon && anon.key_count > 0 && (
                <Card data-card-hover='false'>
                  <CardContent className='space-y-2.5 pt-4 pb-4 text-xs'>
                    <div className='flex items-center justify-between gap-2'>
                      <span className='font-medium'>
                        {t('Anonymous contributors ({{count}})', {
                          count: formatNumber(anon.key_count, locale),
                        })}
                      </span>
                      <Badge variant='outline'>{t('Aggregated')}</Badge>
                    </div>
                    <div className='flex justify-between tabular-nums'>
                      <span className='text-muted-foreground'>
                        {t('Opus / V5 available')}
                      </span>
                      <span>
                        {formatNumber(anon.available_usage_percent, locale)}%
                      </span>
                    </div>
                    <div className='flex justify-between tabular-nums'>
                      <span className='text-muted-foreground'>
                        {t('Anlas available')}
                      </span>
                      <span>{formatNumber(anon.available_anlas, locale)}</span>
                    </div>
                    <div className='text-muted-foreground tabular-nums'>
                      {t('{{images}} img · {{reqs}} req', {
                        images: formatNumber(anon.served_images, locale),
                        reqs: formatNumber(anon.served_requests, locale),
                      })}
                    </div>
                  </CardContent>
                </Card>
              )}
            </div>
          )}
        </div>
      </div>
    )
  }

  return (
    <section
      className='space-y-5'
      aria-labelledby='novelai-shared-pool-heading'
    >
      <div className='border-border flex flex-wrap items-center justify-between gap-3 border-b pb-3'>
        <div className='space-y-0.5'>
          <h2
            id='novelai-shared-pool-heading'
            className='flex items-baseline gap-2 text-sm font-semibold'
          >
            <span className='text-muted-foreground font-mono text-xs font-medium'>
              03
            </span>
            {t('Shared Quota Pool')}
          </h2>
          <p className='text-muted-foreground text-xs'>
            {t(
              'Community members voluntarily share revocable NovelAI tokens (encrypted with AES-256-GCM).'
            )}
          </p>
        </div>

        {!isUnauthorized && (
          <div className='flex items-center gap-2'>
            <Button
              type='button'
              size='sm'
              variant='outline'
              disabled={summaryQuery.isFetching}
              onClick={() => {
                void summaryQuery.refetch()
                void mineQuery.refetch()
              }}
            >
              <RefreshCw
                aria-hidden='true'
                className={cn(
                  'size-3.5',
                  summaryQuery.isFetching && 'animate-spin'
                )}
              />
              {t('Refresh')}
            </Button>
            <Button
              type='button'
              size='sm'
              disabled={!summary?.master_key_configured}
              onClick={() => {
                setEditingItem(null)
                setDialogOpen(true)
              }}
            >
              <Plus className='size-3.5' aria-hidden='true' />
              {t('Contribute my key')}
            </Button>
          </div>
        )}
      </div>

      {body}

      <ContributeKeyDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        editingItem={editingItem}
        turnstileEnabled={Boolean(summary?.turnstile_enabled)}
        turnstileSiteKey={summary?.turnstile_site_key ?? ''}
        onSaved={invalidatePool}
      />

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        onOpenChange={(open) => {
          if (!open) setRevokeTarget(null)
        }}
        title={t('Revoke contributed key?')}
        desc={t(
          'This immediately clears the encrypted token from the database and stops new requests. You can re-contribute the same token later.'
        )}
        confirmText={t('Revoke')}
        destructive
        isLoading={revokeMutation.isPending}
        handleConfirm={() => {
          if (revokeTarget) {
            revokeMutation.mutate(revokeTarget.id)
          }
        }}
      />
    </section>
  )
}
