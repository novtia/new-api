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
  AlertTriangle,
  CheckCircle2,
  Cloud,
  HardDrive,
  Loader2,
  Pencil,
  PlugZap,
  Plus,
  Trash2,
} from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Switch } from '@/components/ui/switch'
import { toIntlLocale } from '@/i18n/languages'
import { api } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import { handleServerError } from '@/lib/handle-server-error'
import { requireServerSuccess } from '@/lib/server-error-message'
import { cn } from '@/lib/utils'

import { SettingsSection } from '../components/settings-section'
import {
  GalleryStorageMountDialog,
  type GalleryStorageMount,
  type GalleryStorageMountPayload,
} from './gallery-storage-mount-dialog'

const BYTES_PER_GIB = 1024 ** 3

type MountsResponse = {
  mounts: GalleryStorageMount[]
  active_mount_id: string
}

const MOUNTS_QUERY_KEY = ['gallery-storage-mounts'] as const

function formatBudgetLabel(
  mount: GalleryStorageMount,
  locale: string | undefined,
  t: (key: string, opts?: Record<string, unknown>) => string
): string {
  if (mount.max_total_bytes <= 0) {
    return mount.backend === 'local'
      ? t('Auto (free disk space)')
      : t('100 GB (default)')
  }
  const gib = mount.max_total_bytes / BYTES_PER_GIB
  return `${formatNumber(Number(gib.toFixed(2)), locale)} GB`
}

export function GalleryStorageSection() {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const queryClient = useQueryClient()

  const [dialogOpen, setDialogOpen] = useState(false)
  const [editingMount, setEditingMount] = useState<GalleryStorageMount | null>(
    null
  )
  const [deletingMount, setDeletingMount] =
    useState<GalleryStorageMount | null>(null)
  const [testingMountId, setTestingMountId] = useState<string | null>(null)

  const mountsQuery = useQuery({
    queryKey: MOUNTS_QUERY_KEY,
    queryFn: async (): Promise<MountsResponse> => {
      const res = await api.get('/api/option/gallery_storage/mounts')
      const body = requireServerSuccess(res.data)
      return body.data as MountsResponse
    },
  })

  const refreshMounts = () => {
    void queryClient.invalidateQueries({ queryKey: MOUNTS_QUERY_KEY })
    void queryClient.invalidateQueries({ queryKey: ['system-options'] })
  }

  const saveMutation = useMutation({
    mutationFn: async (params: {
      payload: GalleryStorageMountPayload
      mountId: string | null
    }) => {
      const res = params.mountId
        ? await api.put(
            `/api/option/gallery_storage/mounts/${encodeURIComponent(params.mountId)}`,
            params.payload
          )
        : await api.post('/api/option/gallery_storage/mounts', params.payload)
      return requireServerSuccess(res.data)
    },
    onSuccess: (_data, variables) => {
      refreshMounts()
      setDialogOpen(false)
      setEditingMount(null)
      toast.success(
        variables.mountId
          ? t('Storage mount updated')
          : t('Storage mount added')
      )
    },
    onError: (error) => {
      handleServerError(error, t('Failed to save storage mount'))
    },
  })

  const toggleMutation = useMutation({
    mutationFn: async (params: { id: string; enabled: boolean }) => {
      const res = await api.post(
        `/api/option/gallery_storage/mounts/${encodeURIComponent(params.id)}/toggle`,
        { enabled: params.enabled }
      )
      return requireServerSuccess(res.data)
    },
    onSuccess: (_data, variables) => {
      refreshMounts()
      toast.success(
        variables.enabled ? t('Storage mount enabled') : t('Storage mount disabled')
      )
    },
    onError: (error) => {
      handleServerError(error, t('Failed to update storage mount'))
    },
  })

  const activateMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await api.post(
        `/api/option/gallery_storage/mounts/${encodeURIComponent(id)}/activate`
      )
      return requireServerSuccess(res.data)
    },
    onSuccess: () => {
      refreshMounts()
      toast.success(t('Active storage mount switched'))
    },
    onError: (error) => {
      handleServerError(error, t('Failed to switch active storage mount'))
    },
  })

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await api.delete(
        `/api/option/gallery_storage/mounts/${encodeURIComponent(id)}`
      )
      return requireServerSuccess(res.data)
    },
    onSuccess: () => {
      refreshMounts()
      setDeletingMount(null)
      toast.success(t('Storage mount removed'))
    },
    onError: (error) => {
      handleServerError(error, t('Failed to delete storage mount'))
    },
  })

  const testCardMutation = useMutation({
    mutationFn: async (mountId: string) => {
      setTestingMountId(mountId)
      const res = await api.post('/api/option/gallery_storage/test', {
        mount_id: mountId,
      })
      return requireServerSuccess(res.data)
    },
    onSuccess: () => {
      toast.success(t('Object storage connection succeeded'))
    },
    onError: (error) => {
      handleServerError(error, t('Object storage connection failed'))
    },
    onSettled: () => {
      setTestingMountId(null)
    },
  })

  const openCreateDialog = () => {
    setEditingMount(null)
    setDialogOpen(true)
  }

  const openEditDialog = (mount: GalleryStorageMount) => {
    setEditingMount(mount)
    setDialogOpen(true)
  }

  const handleSave = async (
    payload: GalleryStorageMountPayload,
    mountId: string | null
  ) => {
    await saveMutation.mutateAsync({ payload, mountId })
  }

  const mounts = mountsQuery.data?.mounts ?? []
  const activeMountId = mountsQuery.data?.active_mount_id ?? ''

  return (
    <SettingsSection title={t('Gallery Storage')}>
      <div className='flex flex-col gap-4'>
        <div className='flex flex-wrap items-center justify-between gap-3'>
          <p className='text-muted-foreground max-w-2xl text-sm'>
            {t(
              'Mount multiple storage backends simultaneously. New uploads write to the active mount, while reads check all enabled mounts in order. Changes take effect immediately.'
            )}
          </p>
          <Button type='button' size='sm' onClick={openCreateDialog}>
            <Plus className='size-4' aria-hidden='true' />
            {t('Add storage')}
          </Button>
        </div>

        {mountsQuery.isLoading ? (
          <LoadingState message={t('Loading storage mounts...')} />
        ) : null}

        {mountsQuery.isError ? (
          <ErrorState
            title={t('Failed to load storage mounts')}
            onRetry={() => void mountsQuery.refetch()}
          />
        ) : null}

        {!mountsQuery.isLoading && !mountsQuery.isError ? (
          <>
            {!activeMountId ? (
              <Alert variant='destructive'>
                <AlertTriangle aria-hidden='true' />
                <AlertTitle>{t('No active storage mount')}</AlertTitle>
                <AlertDescription>
                  {t(
                    'New gallery uploads are paused until a mount is enabled and set as the active write target.'
                  )}
                </AlertDescription>
              </Alert>
            ) : null}

            <div className='grid grid-cols-1 gap-4 lg:grid-cols-2'>
              {mounts.map((mount) => {
                const isS3 = mount.backend === 's3'
                const isTesting =
                  testCardMutation.isPending && testingMountId === mount.id
                const isToggling =
                  toggleMutation.isPending &&
                  toggleMutation.variables?.id === mount.id
                const isActivating =
                  activateMutation.isPending &&
                  activateMutation.variables === mount.id
                const subtitle = isS3
                  ? mount.endpoint || t('Endpoint not set')
                  : t('Server local filesystem')

                return (
                  <Card
                    key={mount.id}
                    size='sm'
                    className={cn(
                      'transition-opacity',
                      mount.is_active && 'ring-primary/50 ring-2',
                      !mount.enabled && 'opacity-75'
                    )}
                  >
                    <CardHeader>
                      <div className='flex min-w-0 items-start gap-2.5'>
                        <div className='bg-muted text-foreground flex size-8 shrink-0 items-center justify-center rounded-lg'>
                          {isS3 ? (
                            <Cloud className='size-4' aria-hidden='true' />
                          ) : (
                            <HardDrive className='size-4' aria-hidden='true' />
                          )}
                        </div>
                        <div className='min-w-0 flex-1 space-y-1'>
                          <CardTitle className='truncate'>
                            {mount.name}
                          </CardTitle>
                          <CardDescription className='truncate font-mono text-xs'>
                            {subtitle}
                          </CardDescription>
                          <div className='flex flex-wrap items-center gap-1.5 pt-0.5'>
                            {mount.is_active ? (
                              <Badge variant='default'>
                                {t('Active target')}
                              </Badge>
                            ) : null}
                            <Badge
                              variant={mount.enabled ? 'secondary' : 'outline'}
                            >
                              {mount.enabled ? t('Enabled') : t('Disabled')}
                            </Badge>
                            <Badge variant='outline'>
                              {isS3 ? 'S3' : t('Local')}
                            </Badge>
                          </div>
                        </div>
                      </div>
                      <CardAction>
                        <Switch
                          checked={mount.enabled}
                          disabled={isToggling}
                          aria-label={t('Toggle {{name}}', {
                            name: mount.name,
                          })}
                          onCheckedChange={(checked) => {
                            toggleMutation.mutate({
                              id: mount.id,
                              enabled: checked,
                            })
                          }}
                        />
                      </CardAction>
                    </CardHeader>

                    <CardContent className='grid grid-cols-2 gap-x-4 gap-y-2 text-xs'>
                      {isS3 ? (
                        <>
                          <div className='min-w-0'>
                            <div className='text-muted-foreground'>
                              {t('Bucket')}
                            </div>
                            <div className='truncate font-mono'>
                              {mount.bucket || '—'}
                            </div>
                          </div>
                          <div className='min-w-0'>
                            <div className='text-muted-foreground'>
                              {t('Prefix')}
                            </div>
                            <div className='truncate font-mono'>
                              {mount.prefix || '—'}
                            </div>
                          </div>
                          <div className='min-w-0'>
                            <div className='text-muted-foreground'>
                              {t('Region')}
                            </div>
                            <div className='truncate font-mono'>
                              {mount.region || 'us-east-1'}
                            </div>
                          </div>
                          <div className='min-w-0'>
                            <div className='text-muted-foreground'>
                              {t('Credentials')}
                            </div>
                            <div className='truncate'>
                              {mount.secret_configured
                                ? t('Key configured')
                                : t('Key missing')}
                            </div>
                          </div>
                        </>
                      ) : (
                        <div className='col-span-2 min-w-0'>
                          <div className='text-muted-foreground'>
                            {t('Mount role')}
                          </div>
                          <div className='truncate'>
                            {t(
                              'Reads existing local files when enabled and accepts uploads when active.'
                            )}
                          </div>
                        </div>
                      )}
                      <div className='col-span-2 min-w-0'>
                        <div className='text-muted-foreground'>
                          {t('Storage budget')}
                        </div>
                        <div className='truncate'>
                          {formatBudgetLabel(mount, locale, t)}
                        </div>
                      </div>
                    </CardContent>

                    <CardFooter className='flex-wrap justify-between gap-2'>
                      <div>
                        {mount.is_active ? (
                          <span className='text-primary inline-flex items-center gap-1.5 text-xs font-medium'>
                            <CheckCircle2
                              className='size-3.5'
                              aria-hidden='true'
                            />
                            {t('In use')}
                          </span>
                        ) : (
                          <Button
                            type='button'
                            variant='secondary'
                            size='xs'
                            disabled={isActivating}
                            onClick={() => activateMutation.mutate(mount.id)}
                          >
                            {isActivating ? (
                              <Loader2
                                className='size-3.5 animate-spin'
                                aria-hidden='true'
                              />
                            ) : null}
                            {t('Set active')}
                          </Button>
                        )}
                      </div>

                      <div className='flex items-center gap-1.5'>
                        {isS3 ? (
                          <Button
                            type='button'
                            variant='outline'
                            size='xs'
                            disabled={isTesting}
                            onClick={() => testCardMutation.mutate(mount.id)}
                          >
                            {isTesting ? (
                              <Loader2
                                className='size-3.5 animate-spin'
                                aria-hidden='true'
                              />
                            ) : (
                              <PlugZap
                                className='size-3.5'
                                aria-hidden='true'
                              />
                            )}
                            {t('Test')}
                          </Button>
                        ) : null}
                        <Button
                          type='button'
                          variant='outline'
                          size='xs'
                          onClick={() => openEditDialog(mount)}
                        >
                          <Pencil className='size-3.5' aria-hidden='true' />
                          {t('Edit')}
                        </Button>
                        {isS3 ? (
                          <Button
                            type='button'
                            variant='ghost'
                            size='xs'
                            aria-label={t('Delete {{name}}', {
                              name: mount.name,
                            })}
                            onClick={() => setDeletingMount(mount)}
                          >
                            <Trash2
                              className='text-destructive size-3.5'
                              aria-hidden='true'
                            />
                          </Button>
                        ) : null}
                      </div>
                    </CardFooter>
                  </Card>
                )
              })}
            </div>
          </>
        ) : null}
      </div>

      <GalleryStorageMountDialog
        open={dialogOpen}
        onOpenChange={(open) => {
          setDialogOpen(open)
          if (!open) setEditingMount(null)
        }}
        mount={editingMount}
        isSaving={saveMutation.isPending}
        onSave={handleSave}
      />

      <ConfirmDialog
        open={deletingMount !== null}
        onOpenChange={(open) => {
          if (!open) setDeletingMount(null)
        }}
        title={t('Remove storage mount?')}
        desc={t(
          'This removes "{{name}}" from the mount list. Objects stored inside the bucket are not deleted.',
          { name: deletingMount?.name ?? '' }
        )}
        confirmText={t('Remove')}
        destructive
        isLoading={deleteMutation.isPending}
        handleConfirm={() => {
          if (deletingMount) {
            deleteMutation.mutate(deletingMount.id)
          }
        }}
      />
    </SettingsSection>
  )
}
