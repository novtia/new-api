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
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Trash2,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { CopyButton } from '@/components/copy-button'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { PasswordInput } from '@/components/password-input'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { toIntlLocale } from '@/i18n/languages'
import { api } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import { handleServerError } from '@/lib/handle-server-error'
import { requireServerSuccess } from '@/lib/server-error-message'

import { SettingsSection } from '../components/settings-section'

export type GalleryDiscordChannelConfig = {
  channel_id: string
  collection_name: string
  thread_as_collection: boolean
  scan_threads: boolean | null
  require_metadata: boolean | null
  visibility: 'public' | 'private'
  is_r18: boolean | null
  dedup_scope: 'public' | 'owner' | 'none'
}

export type GalleryDiscordSyncConfig = {
  enabled: boolean
  guild_id: string
  poll_interval_seconds: number
  collection_owner_discord_id: string
  channels: GalleryDiscordChannelConfig[]
}

export type GalleryDiscordSyncStats = {
  created: number
  dup: number
  skipped: number
  errors: number
  retryable_errors: number
}

export type GalleryDiscordSyncStatus = {
  running: boolean
  last_run_at: number
  last_success_at: number
  last_error: string
  last_stats: GalleryDiscordSyncStats
}

type GalleryDiscordResponse = {
  config: GalleryDiscordSyncConfig
  discord_bot_token_configured: boolean
  bot_token_configured: boolean
  status: GalleryDiscordSyncStatus
  token?: string
}

const DISCORD_SYNC_QUERY_KEY = ['gallery-discord-sync'] as const

type ChannelDraft = GalleryDiscordChannelConfig & {
  _key: string
}

let nextChannelKey = 1

function makeChannelKey(): string {
  const id = `dc-ch-${nextChannelKey}`
  nextChannelKey += 1
  return id
}

function toChannelDrafts(
  channels: GalleryDiscordChannelConfig[]
): ChannelDraft[] {
  return channels.map((ch) => ({
    ...ch,
    scan_threads: ch.scan_threads ?? true,
    require_metadata: ch.require_metadata ?? true,
    _key: makeChannelKey(),
  }))
}

function stripChannelDrafts(
  channels: ChannelDraft[]
): GalleryDiscordChannelConfig[] {
  return channels.map((ch) => ({
    channel_id: ch.channel_id.trim(),
    collection_name: ch.collection_name.trim(),
    thread_as_collection: ch.thread_as_collection,
    scan_threads: ch.scan_threads,
    require_metadata: ch.require_metadata,
    visibility: ch.visibility,
    is_r18: ch.is_r18,
    dedup_scope: ch.dedup_scope,
  }))
}

function createEmptyChannel(): ChannelDraft {
  return {
    _key: makeChannelKey(),
    channel_id: '',
    collection_name: '',
    thread_as_collection: false,
    scan_threads: true,
    require_metadata: true,
    visibility: 'public',
    is_r18: null,
    dedup_scope: 'public',
  }
}

function syncStatusBadgeVariant(
  running: boolean,
  lastError: string
): 'destructive' | 'default' | 'secondary' {
  if (lastError) return 'destructive'
  if (running) return 'default'
  return 'secondary'
}

function r18ToSelectValue(val: boolean | null): 'auto' | 'true' | 'false' {
  if (val === true) return 'true'
  if (val === false) return 'false'
  return 'auto'
}

function selectValueToR18(val: string | null): boolean | null {
  if (val === 'true') return true
  if (val === 'false') return false
  return null
}

function formatUnixTime(ts: number, locale: string | undefined): string {
  if (!Number.isFinite(ts) || ts <= 0) return '—'
  return new Date(ts * 1000).toLocaleString(locale)
}

function syncStatusLabelKey(
  enabled: boolean,
  running: boolean,
  lastError: string
): string {
  if (running) return 'Syncing'
  if (!enabled) return 'Disabled'
  if (lastError) return 'Error'
  return 'Active'
}

export function GalleryDiscordSyncSection() {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const queryClient = useQueryClient()

  const [draft, setDraft] = useState<
    Omit<GalleryDiscordSyncConfig, 'channels'> & { channels: ChannelDraft[] }
  >({
    enabled: false,
    guild_id: '',
    poll_interval_seconds: 60,
    collection_owner_discord_id: '',
    channels: [],
  })
  const [tokenInput, setTokenInput] = useState('')
  const [initialized, setInitialized] = useState(false)
  const [generatedBotToken, setGeneratedBotToken] = useState<string | null>(
    null
  )
  const [confirmClearDiscordToken, setConfirmClearDiscordToken] =
    useState(false)
  const [confirmRevokeBotToken, setConfirmRevokeBotToken] = useState(false)

  const configQuery = useQuery({
    queryKey: DISCORD_SYNC_QUERY_KEY,
    queryFn: async (): Promise<GalleryDiscordResponse> => {
      const res = await api.get('/api/option/gallery_discord')
      const body = requireServerSuccess(res.data)
      return body.data as GalleryDiscordResponse
    },
    refetchInterval: (query) =>
      query.state.data?.status.running ? 5000 : false,
  })

  useEffect(() => {
    if (configQuery.data && !initialized) {
      setDraft({
        ...configQuery.data.config,
        channels: toChannelDrafts(configQuery.data.config.channels),
      })
      setInitialized(true)
    }
  }, [configQuery.data, initialized])

  const applyServerResponse = (data: GalleryDiscordResponse) => {
    queryClient.setQueryData(DISCORD_SYNC_QUERY_KEY, data)
    setDraft({
      ...data.config,
      channels: toChannelDrafts(data.config.channels),
    })
  }

  const saveMutation = useMutation({
    mutationFn: async (payload: {
      config: GalleryDiscordSyncConfig
      discord_bot_token?: string
      clear_discord_bot_token?: boolean
    }): Promise<GalleryDiscordResponse> => {
      const res = await api.put('/api/option/gallery_discord', {
        ...payload.config,
        discord_bot_token: payload.discord_bot_token,
        clear_discord_bot_token: payload.clear_discord_bot_token,
      })
      const body = requireServerSuccess(res.data)
      return body.data as GalleryDiscordResponse
    },
    onSuccess: (data, variables) => {
      applyServerResponse(data)
      setTokenInput('')
      setConfirmClearDiscordToken(false)
      toast.success(
        variables.clear_discord_bot_token
          ? t('Discord bot token cleared')
          : t('Discord sync settings saved')
      )
    },
    onError: (error) => {
      handleServerError(error, t('Failed to save Discord sync settings'))
    },
  })

  const syncMutation = useMutation({
    mutationFn: async (): Promise<GalleryDiscordResponse> => {
      const res = await api.post('/api/option/gallery_discord/sync')
      const body = requireServerSuccess(res.data)
      return body.data as GalleryDiscordResponse
    },
    onSuccess: (data) => {
      queryClient.setQueryData(DISCORD_SYNC_QUERY_KEY, data)
      toast.success(t('Discord sync triggered'))
    },
    onError: (error) => {
      handleServerError(error, t('Failed to trigger Discord sync'))
    },
  })

  const rotateBotTokenMutation = useMutation({
    mutationFn: async (): Promise<GalleryDiscordResponse> => {
      const res = await api.post('/api/option/gallery_discord/bot_token/rotate')
      const body = requireServerSuccess(res.data)
      return body.data as GalleryDiscordResponse
    },
    onSuccess: (data) => {
      queryClient.setQueryData(DISCORD_SYNC_QUERY_KEY, data)
      setGeneratedBotToken(data.token ?? null)
      toast.success(t('New bot ingest token generated'))
    },
    onError: (error) => {
      handleServerError(error, t('Failed to generate bot ingest token'))
    },
  })

  const revokeBotTokenMutation = useMutation({
    mutationFn: async (): Promise<GalleryDiscordResponse> => {
      const res = await api.delete('/api/option/gallery_discord/bot_token')
      const body = requireServerSuccess(res.data)
      return body.data as GalleryDiscordResponse
    },
    onSuccess: (data) => {
      queryClient.setQueryData(DISCORD_SYNC_QUERY_KEY, data)
      setGeneratedBotToken(null)
      setConfirmRevokeBotToken(false)
      toast.success(t('Bot ingest token revoked'))
    },
    onError: (error) => {
      handleServerError(error, t('Failed to revoke bot ingest token'))
    },
  })

  const updateChannel = (
    index: number,
    patch: Partial<GalleryDiscordChannelConfig>
  ) => {
    setDraft((prev) => ({
      ...prev,
      channels: prev.channels.map((ch, idx) =>
        idx === index ? { ...ch, ...patch } : ch
      ),
    }))
  }

  const removeChannel = (index: number) => {
    setDraft((prev) => ({
      ...prev,
      channels: prev.channels.filter((_, idx) => idx !== index),
    }))
  }

  const handleSave = () => {
    const trimmedToken = tokenInput.trim()
    saveMutation.mutate({
      config: {
        ...draft,
        guild_id: draft.guild_id.trim(),
        collection_owner_discord_id: draft.collection_owner_discord_id.trim(),
        poll_interval_seconds: Number(draft.poll_interval_seconds) || 60,
        channels: stripChannelDrafts(draft.channels),
      },
      discord_bot_token: trimmedToken || undefined,
    })
  }

  const discordTokenConfigured =
    configQuery.data?.discord_bot_token_configured ?? false
  const botTokenConfigured = configQuery.data?.bot_token_configured ?? false
  const status = configQuery.data?.status
  const statusKey = syncStatusLabelKey(
    configQuery.data?.config.enabled ?? false,
    status?.running ?? false,
    status?.last_error ?? ''
  )

  return (
    <SettingsSection title={t('Gallery Discord Sync')}>
      <div className='flex flex-col gap-4'>
        <p className='text-muted-foreground max-w-2xl text-sm'>
          {t(
            'All Discord sync settings, bot tokens, and sync cursors are stored in the database and run directly inside the server. No environment variables or config files are required.'
          )}
        </p>

        {configQuery.isLoading ? (
          <LoadingState message={t('Loading Discord sync settings...')} />
        ) : null}

        {configQuery.isError ? (
          <ErrorState
            title={t('Failed to load Discord sync settings')}
            onRetry={() => void configQuery.refetch()}
          />
        ) : null}

        {!configQuery.isLoading && !configQuery.isError ? (
          <>
            <Card size='sm'>
              <CardHeader>
                <div className='flex flex-wrap items-center justify-between gap-2'>
                  <div>
                    <CardTitle>{t('Sync Status')}</CardTitle>
                    <CardDescription>
                      {t('Runs automatically on the master node.')}
                    </CardDescription>
                  </div>
                  <div className='flex items-center gap-2'>
                    <Badge
                      variant={syncStatusBadgeVariant(
                        status?.running ?? false,
                        status?.last_error ?? ''
                      )}
                    >
                      {t(statusKey)}
                    </Badge>
                    <Button
                      type='button'
                      size='sm'
                      variant='outline'
                      disabled={
                        syncMutation.isPending ||
                        !(configQuery.data?.config.enabled ?? false)
                      }
                      onClick={() => syncMutation.mutate()}
                    >
                      {syncMutation.isPending ? (
                        <Loader2
                          className='size-3.5 animate-spin'
                          aria-hidden='true'
                        />
                      ) : (
                        <RefreshCw className='size-3.5' aria-hidden='true' />
                      )}
                      {t('Sync now')}
                    </Button>
                  </div>
                </div>
              </CardHeader>
              <CardContent className='grid grid-cols-2 gap-4 text-xs sm:grid-cols-3 lg:grid-cols-6'>
                <div>
                  <div className='text-muted-foreground'>{t('Last run')}</div>
                  <div>{formatUnixTime(status?.last_run_at ?? 0, locale)}</div>
                </div>
                <div>
                  <div className='text-muted-foreground'>
                    {t('Last success')}
                  </div>
                  <div>
                    {formatUnixTime(status?.last_success_at ?? 0, locale)}
                  </div>
                </div>
                <div>
                  <div className='text-muted-foreground'>{t('Created')}</div>
                  <div>
                    {formatNumber(status?.last_stats.created ?? 0, locale)}
                  </div>
                </div>
                <div>
                  <div className='text-muted-foreground'>{t('Duplicates')}</div>
                  <div>{formatNumber(status?.last_stats.dup ?? 0, locale)}</div>
                </div>
                <div>
                  <div className='text-muted-foreground'>{t('Skipped')}</div>
                  <div>
                    {formatNumber(status?.last_stats.skipped ?? 0, locale)}
                  </div>
                </div>
                <div>
                  <div className='text-muted-foreground'>{t('Errors')}</div>
                  <div>
                    {formatNumber(status?.last_stats.errors ?? 0, locale)}
                  </div>
                </div>
                {status?.last_error ? (
                  <Alert variant='destructive' className='col-span-full'>
                    <AlertTriangle aria-hidden='true' />
                    <AlertTitle>{t('Last sync error')}</AlertTitle>
                    <AlertDescription className='font-mono text-xs break-all'>
                      {status.last_error}
                    </AlertDescription>
                  </Alert>
                ) : null}
              </CardContent>
            </Card>

            <Card size='sm'>
              <CardHeader>
                <CardTitle>{t('Worker Configuration')}</CardTitle>
                <CardDescription>
                  {t(
                    'Store the Discord Bot Token and channel rules in the database.'
                  )}
                </CardDescription>
              </CardHeader>
              <CardContent className='flex flex-col gap-4'>
                <div className='flex items-center justify-between gap-4 rounded-lg border p-3'>
                  <div className='space-y-0.5'>
                    <Label htmlFor='gallery-discord-enabled'>
                      {t('Enable background sync')}
                    </Label>
                    <p className='text-muted-foreground text-xs'>
                      {t(
                        'Polls configured channels and forum threads into the gallery.'
                      )}
                    </p>
                  </div>
                  <Switch
                    id='gallery-discord-enabled'
                    checked={draft.enabled}
                    onCheckedChange={(checked) =>
                      setDraft((prev) => ({ ...prev, enabled: checked }))
                    }
                  />
                </div>

                <div className='grid grid-cols-1 gap-4 md:grid-cols-2'>
                  <div className='space-y-1.5'>
                    <div className='flex items-center justify-between gap-2'>
                      <Label htmlFor='gallery-discord-token'>
                        {t('Discord Bot Token')}
                      </Label>
                      <Badge
                        variant={
                          discordTokenConfigured ? 'secondary' : 'outline'
                        }
                      >
                        {discordTokenConfigured
                          ? t('Configured')
                          : t('Not configured')}
                      </Badge>
                    </div>
                    <PasswordInput
                      id='gallery-discord-token'
                      value={tokenInput}
                      placeholder={
                        discordTokenConfigured
                          ? t('Leave blank to keep existing token')
                          : t('Paste Discord bot token')
                      }
                      autoComplete='new-password'
                      onChange={(event) => setTokenInput(event.target.value)}
                    />
                    {discordTokenConfigured ? (
                      <Button
                        type='button'
                        size='xs'
                        variant='ghost'
                        className='text-destructive px-0'
                        onClick={() => setConfirmClearDiscordToken(true)}
                      >
                        {t('Clear saved token')}
                      </Button>
                    ) : null}
                  </div>

                  <div className='space-y-1.5'>
                    <Label htmlFor='gallery-discord-guild'>
                      {t('Discord Guild ID')}
                    </Label>
                    <Input
                      id='gallery-discord-guild'
                      value={draft.guild_id}
                      placeholder='1587426707508437036'
                      className='font-mono'
                      onChange={(event) =>
                        setDraft((prev) => ({
                          ...prev,
                          guild_id: event.target.value,
                        }))
                      }
                    />
                  </div>

                  <div className='space-y-1.5'>
                    <Label htmlFor='gallery-discord-interval'>
                      {t('Poll interval (seconds)')}
                    </Label>
                    <Input
                      id='gallery-discord-interval'
                      type='number'
                      min={15}
                      max={86400}
                      value={String(draft.poll_interval_seconds)}
                      onChange={(event) =>
                        setDraft((prev) => ({
                          ...prev,
                          poll_interval_seconds:
                            Number(event.target.value) || 60,
                        }))
                      }
                    />
                  </div>

                  <div className='space-y-1.5'>
                    <Label htmlFor='gallery-discord-owner'>
                      {t('Collection owner Discord ID')}
                    </Label>
                    <Input
                      id='gallery-discord-owner'
                      value={draft.collection_owner_discord_id}
                      placeholder={t('Optional')}
                      className='font-mono'
                      onChange={(event) =>
                        setDraft((prev) => ({
                          ...prev,
                          collection_owner_discord_id: event.target.value,
                        }))
                      }
                    />
                  </div>
                </div>

                <div className='space-y-3 pt-2'>
                  <div className='flex flex-wrap items-center justify-between gap-2'>
                    <Label>{t('Synced Channels')}</Label>
                    <Button
                      type='button'
                      size='sm'
                      variant='outline'
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          channels: [...prev.channels, createEmptyChannel()],
                        }))
                      }
                    >
                      <Plus className='size-3.5' aria-hidden='true' />
                      {t('Add channel')}
                    </Button>
                  </div>

                  {draft.channels.length === 0 ? (
                    <div className='text-muted-foreground rounded-lg border border-dashed p-4 text-center text-xs'>
                      {t('No Discord channels configured yet.')}
                    </div>
                  ) : null}

                  {draft.channels.map((ch, idx) => (
                    <div
                      key={ch._key}
                      className='grid grid-cols-1 gap-3 rounded-lg border p-3 md:grid-cols-2 lg:grid-cols-4'
                    >
                      <div className='space-y-1'>
                        <Label htmlFor={`dc-ch-id-${idx}`}>
                          {t('Channel ID')}
                        </Label>
                        <Input
                          id={`dc-ch-id-${idx}`}
                          value={ch.channel_id}
                          placeholder='1587426709886599254'
                          className='font-mono text-xs'
                          onChange={(event) =>
                            updateChannel(idx, {
                              channel_id: event.target.value,
                            })
                          }
                        />
                      </div>

                      <div className='space-y-1'>
                        <Label htmlFor={`dc-ch-col-${idx}`}>
                          {t('Collection name')}
                        </Label>
                        <Input
                          id={`dc-ch-col-${idx}`}
                          value={ch.collection_name}
                          placeholder={t('Auto from channel name')}
                          onChange={(event) =>
                            updateChannel(idx, {
                              collection_name: event.target.value,
                            })
                          }
                        />
                      </div>

                      <div className='space-y-1'>
                        <Label>{t('R18 mode')}</Label>
                        <Select
                          items={[
                            {
                              value: 'auto',
                              label: t('Auto (channel NSFW & prompt)'),
                            },
                            { value: 'true', label: t('Force R18') },
                            { value: 'false', label: t('Force SFW') },
                          ]}
                          value={r18ToSelectValue(ch.is_r18)}
                          onValueChange={(val) =>
                            updateChannel(idx, {
                              is_r18: selectValueToR18(val),
                            })
                          }
                        >
                          <SelectTrigger className='w-full'>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent alignItemWithTrigger={false}>
                            <SelectGroup>
                              <SelectItem value='auto'>
                                {t('Auto (channel NSFW & prompt)')}
                              </SelectItem>
                              <SelectItem value='true'>
                                {t('Force R18')}
                              </SelectItem>
                              <SelectItem value='false'>
                                {t('Force SFW')}
                              </SelectItem>
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                      </div>

                      <div className='space-y-1'>
                        <Label>{t('Dedup scope')}</Label>
                        <Select
                          items={[
                            { value: 'public', label: t('Public only') },
                            { value: 'owner', label: t('Per author') },
                            { value: 'none', label: t('No dedup') },
                          ]}
                          value={ch.dedup_scope}
                          onValueChange={(val) => {
                            if (
                              val === 'public' ||
                              val === 'owner' ||
                              val === 'none'
                            ) {
                              updateChannel(idx, { dedup_scope: val })
                            }
                          }}
                        >
                          <SelectTrigger className='w-full'>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent alignItemWithTrigger={false}>
                            <SelectGroup>
                              <SelectItem value='public'>
                                {t('Public only')}
                              </SelectItem>
                              <SelectItem value='owner'>
                                {t('Per author')}
                              </SelectItem>
                              <SelectItem value='none'>
                                {t('No dedup')}
                              </SelectItem>
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                      </div>

                      <div className='space-y-1'>
                        <Label>{t('Visibility')}</Label>
                        <Select
                          items={[
                            { value: 'public', label: t('Public') },
                            { value: 'private', label: t('Private') },
                          ]}
                          value={ch.visibility}
                          onValueChange={(val) => {
                            if (val === 'public' || val === 'private') {
                              updateChannel(idx, { visibility: val })
                            }
                          }}
                        >
                          <SelectTrigger className='w-full'>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent alignItemWithTrigger={false}>
                            <SelectGroup>
                              <SelectItem value='public'>
                                {t('Public')}
                              </SelectItem>
                              <SelectItem value='private'>
                                {t('Private')}
                              </SelectItem>
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                      </div>

                      <div className='flex items-center justify-between gap-2 rounded-md border px-3 py-2'>
                        <Label htmlFor={`dc-ch-thread-col-${idx}`}>
                          {t('Thread as collection')}
                        </Label>
                        <Switch
                          id={`dc-ch-thread-col-${idx}`}
                          checked={ch.thread_as_collection}
                          onCheckedChange={(checked) =>
                            updateChannel(idx, {
                              thread_as_collection: checked,
                            })
                          }
                        />
                      </div>

                      <div className='flex items-center justify-between gap-2 rounded-md border px-3 py-2'>
                        <Label htmlFor={`dc-ch-scan-threads-${idx}`}>
                          {t('Scan threads')}
                        </Label>
                        <Switch
                          id={`dc-ch-scan-threads-${idx}`}
                          checked={ch.scan_threads ?? true}
                          onCheckedChange={(checked) =>
                            updateChannel(idx, { scan_threads: checked })
                          }
                        />
                      </div>

                      <div className='flex items-center justify-between gap-2 rounded-md border px-3 py-2'>
                        <Label htmlFor={`dc-ch-require-meta-${idx}`}>
                          {t('Require metadata')}
                        </Label>
                        <Switch
                          id={`dc-ch-require-meta-${idx}`}
                          checked={ch.require_metadata ?? true}
                          onCheckedChange={(checked) =>
                            updateChannel(idx, { require_metadata: checked })
                          }
                        />
                      </div>

                      <div className='flex items-center justify-end lg:col-span-full'>
                        <Button
                          type='button'
                          variant='ghost'
                          size='sm'
                          aria-label={t('Remove channel')}
                          onClick={() => removeChannel(idx)}
                        >
                          <Trash2
                            className='text-destructive size-4'
                            aria-hidden='true'
                          />
                          {t('Remove')}
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
              <CardFooter className='justify-end'>
                <Button
                  type='button'
                  disabled={saveMutation.isPending}
                  onClick={handleSave}
                >
                  {saveMutation.isPending ? (
                    <Loader2
                      className='size-4 animate-spin'
                      aria-hidden='true'
                    />
                  ) : (
                    <Save className='size-4' aria-hidden='true' />
                  )}
                  {t('Save Discord sync settings')}
                </Button>
              </CardFooter>
            </Card>

            <Card size='sm'>
              <CardHeader>
                <div className='flex flex-wrap items-center justify-between gap-2'>
                  <div>
                    <CardTitle>{t('External Bot Ingest Token')}</CardTitle>
                    <CardDescription>
                      {t(
                        'Optional Bearer token for external bots calling /api/gallery/bot/check and /api/gallery/bot/ingest. Only its SHA-256 hash is stored in the database.'
                      )}
                    </CardDescription>
                  </div>
                  <Badge variant={botTokenConfigured ? 'secondary' : 'outline'}>
                    {botTokenConfigured
                      ? t('Configured')
                      : t('Not configured')}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className='flex flex-col gap-3'>
                {generatedBotToken ? (
                  <Alert>
                    <KeyRound aria-hidden='true' />
                    <AlertTitle>{t('Copy this token now')}</AlertTitle>
                    <AlertDescription className='flex flex-wrap items-center gap-2'>
                      <code className='bg-muted rounded px-2 py-1 font-mono text-xs break-all'>
                        {generatedBotToken}
                      </code>
                      <CopyButton value={generatedBotToken} size='sm' />
                    </AlertDescription>
                  </Alert>
                ) : null}
                <div className='flex flex-wrap items-center gap-2'>
                  <Button
                    type='button'
                    size='sm'
                    variant='outline'
                    disabled={rotateBotTokenMutation.isPending}
                    onClick={() => rotateBotTokenMutation.mutate()}
                  >
                    {rotateBotTokenMutation.isPending ? (
                      <Loader2
                        className='size-3.5 animate-spin'
                        aria-hidden='true'
                      />
                    ) : (
                      <KeyRound className='size-3.5' aria-hidden='true' />
                    )}
                    {botTokenConfigured
                      ? t('Rotate token')
                      : t('Generate token')}
                  </Button>
                  {botTokenConfigured ? (
                    <Button
                      type='button'
                      size='sm'
                      variant='ghost'
                      className='text-destructive'
                      onClick={() => setConfirmRevokeBotToken(true)}
                    >
                      {t('Revoke token')}
                    </Button>
                  ) : null}
                </div>
              </CardContent>
            </Card>
          </>
        ) : null}
      </div>

      <ConfirmDialog
        open={confirmClearDiscordToken}
        onOpenChange={setConfirmClearDiscordToken}
        title={t('Clear Discord bot token?')}
        desc={t(
          'This removes the saved Discord Bot Token from the database and disables background syncing.'
        )}
        confirmText={t('Clear')}
        destructive
        isLoading={saveMutation.isPending}
        handleConfirm={() =>
          saveMutation.mutate({
            config: {
              ...draft,
              enabled: false,
              channels: stripChannelDrafts(draft.channels),
            },
            clear_discord_bot_token: true,
          })
        }
      />

      <ConfirmDialog
        open={confirmRevokeBotToken}
        onOpenChange={setConfirmRevokeBotToken}
        title={t('Revoke bot ingest token?')}
        desc={t(
          'External bots using the current token will immediately lose access to /api/gallery/bot/*.'
        )}
        confirmText={t('Revoke')}
        destructive
        isLoading={revokeBotTokenMutation.isPending}
        handleConfirm={() => revokeBotTokenMutation.mutate()}
      />
    </SettingsSection>
  )
}
