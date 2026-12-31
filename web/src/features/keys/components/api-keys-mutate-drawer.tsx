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
import { useQuery } from '@tanstack/react-query'
import { ChevronDown, KeyRound, Settings2, WalletCards } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useForm, type SubmitErrorHandler } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { DateTimePicker } from '@/components/datetime-picker'
import {
  SideDrawerSection,
  SideDrawerSectionHeader,
  sideDrawerContentClassName,
  sideDrawerFooterClassName,
  sideDrawerFormClassName,
  sideDrawerHeaderClassName,
  sideDrawerSwitchItemClassName,
} from '@/components/drawer-layout'
import { MultiSelect } from '@/components/multi-select'
import { Button } from '@/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { NovelAIPoolPolicyFields } from '@/features/public-pool/components/novelai-pool-policy-fields'
import { RelatedPolicyLink } from '@/features/system-settings/request-policies/related-policy-link'
import { useStatus } from '@/hooks/use-status'
import { getUserModels, getUserGroups } from '@/lib/api'
import {
  formatQuotaWithCurrency,
  getCurrencyDisplay,
  getCurrencyLabel,
} from '@/lib/currency'
import { parseQuotaFromDollars } from '@/lib/format'
import { handleServerError } from '@/lib/handle-server-error'
import {
  requireServerSuccess,
  translateServerText,
} from '@/lib/server-error-message'
import { cn } from '@/lib/utils'

import {
  createApiKey,
  updateApiKey,
  getApiKey,
  getTokenAutoGroups,
} from '../api'
import { ERROR_MESSAGES, SUCCESS_MESSAGES } from '../constants'
import {
  getApiKeyFormSchema,
  type ApiKeyFormValues,
  getApiKeyFormDefaultValues,
  transformFormDataToPayload,
  transformApiKeyToFormDefaults,
} from '../lib'
import type { ApiKey, TokenKeyKind } from '../types'
import {
  ApiKeyGroupCombobox,
  type ApiKeyGroupOption,
} from './api-key-group-combobox'
import { useApiKeys } from './api-keys-provider'
import { AutoGroupOrderEditor } from './auto-group-order-editor'

type ApiKeyMutateDrawerProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  currentRow?: ApiKey
}

export function ApiKeysMutateDrawer({
  open,
  onOpenChange,
  currentRow,
}: ApiKeyMutateDrawerProps) {
  const { t } = useTranslation()
  const isUpdate = !!currentRow
  const currentRowId = currentRow?.id
  const { triggerRefresh, activeKind, onKeyKindChange } = useApiKeys()
  const [selectedCreateKind, setSelectedCreateKind] =
    useState<TokenKeyKind>(activeKind)
  let effectiveKeyKind: TokenKeyKind = selectedCreateKind
  if (isUpdate) {
    effectiveKeyKind = currentRow?.key_kind === 'novelai' ? 'novelai' : 'llm'
  }
  const isNovelAI = effectiveKeyKind === 'novelai'
  const { status, loading: statusLoading } = useStatus()
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [initializedTarget, setInitializedTarget] = useState<string | null>(
    null
  )
  const defaultUseAutoGroup = status?.default_use_auto_group === true

  // Fetch models
  const { data: modelsData } = useQuery({
    queryKey: ['user-models'],
    queryFn: async () => requireServerSuccess(await getUserModels()),
    enabled: open,
    staleTime: 0,
  })

  // Fetch groups
  const {
    data: groupsData,
    isFetched: groupsFetched,
    isFetching: groupsFetching,
  } = useQuery({
    queryKey: ['user-groups'],
    queryFn: async () => requireServerSuccess(await getUserGroups()),
    enabled: open,
    staleTime: 0,
  })

  const {
    data: apiKeyData,
    isFetched: apiKeyFetched,
    isFetching: apiKeyFetching,
  } = useQuery({
    queryKey: ['api-key', currentRowId],
    queryFn: async () =>
      requireServerSuccess(await getApiKey(currentRowId ?? 0)),
    enabled: open && isUpdate && currentRowId !== undefined,
    staleTime: 0,
  })

  const {
    data: autoGroupsData,
    isFetched: autoGroupsFetched,
    isFetching: autoGroupsFetching,
  } = useQuery({
    queryKey: ['token-auto-groups'],
    queryFn: async () => requireServerSuccess(await getTokenAutoGroups()),
    enabled: open,
    staleTime: 0,
  })

  const models = modelsData?.data || []
  const allGroups = useMemo<ApiKeyGroupOption[]>(
    () =>
      Object.entries(groupsData?.data || {}).map(([key, info]) => ({
        value: key,
        label: key,
        desc: info.desc ? translateServerText(t, info.desc) : key,
        ratio: info.ratio,
      })),
    [groupsData, t]
  )
  const hasNovelAIGroup = allGroups.some(
    (g) => g.value.toLowerCase() === 'novelai'
  )
  const novelAIGroupMissing =
    isNovelAI && groupsFetched && !groupsFetching && !hasNovelAIGroup
  const groups = useMemo<ApiKeyGroupOption[]>(
    () =>
      allGroups.filter((group) => {
        const isGroupNovelAI = group.value.toLowerCase() === 'novelai'
        return isNovelAI ? isGroupNovelAI : !isGroupNovelAI
      }),
    [allGroups, isNovelAI]
  )
  const backendHasAuto = !isNovelAI && groups.some((g) => g.value === 'auto')
  const availableAutoGroupNames = useMemo(
    () =>
      groups
        .filter(
          (group) =>
            group.value !== 'auto' && group.value.toLowerCase() !== 'novelai'
        )
        .map((g) => g.value),
    [groups]
  )
  const globalAutoGroups = useMemo(() => {
    const available = new Set(availableAutoGroupNames)
    return (autoGroupsData?.data?.groups || []).filter((group) =>
      available.has(group)
    )
  }, [autoGroupsData, availableAutoGroupNames])
  const globalAutoGroupOptions = useMemo(() => {
    const groupsByValue = new Map(groups.map((group) => [group.value, group]))
    return globalAutoGroups.flatMap((group) => {
      const option = groupsByValue.get(group)
      return option ? [option] : []
    })
  }, [globalAutoGroups, groups])
  const maxAutoGroups =
    Number.isInteger(autoGroupsData?.data?.max_count) &&
    Number(autoGroupsData?.data?.max_count) > 0
      ? Number(autoGroupsData?.data?.max_count)
      : 5
  const schema = useMemo(
    () => getApiKeyFormSchema(t, maxAutoGroups),
    [t, maxAutoGroups]
  )

  const form = useForm<ApiKeyFormValues>({
    resolver: zodResolver(schema),
    defaultValues: getApiKeyFormDefaultValues(
      defaultUseAutoGroup && !isNovelAI,
      effectiveKeyKind
    ),
  })

  // Load existing data when updating
  useEffect(() => {
    if (!open) {
      setSelectedCreateKind(activeKind)
      form.reset(
        getApiKeyFormDefaultValues(
          defaultUseAutoGroup && !isNovelAI && backendHasAuto,
          activeKind
        )
      )
      setInitializedTarget(null)
      return
    }
    if (
      !groupsFetched ||
      groupsFetching ||
      !autoGroupsFetched ||
      autoGroupsFetching
    ) {
      return
    }
    if (isUpdate && (!apiKeyFetched || apiKeyFetching)) return
    if (!isUpdate && statusLoading) return

    const target = isUpdate && currentRow ? `update:${currentRow.id}` : 'create'
    if (initializedTarget === target) return
    if (isUpdate && currentRow) {
      if (apiKeyData?.success && apiKeyData.data) {
        form.reset(
          transformApiKeyToFormDefaults(
            apiKeyData.data,
            availableAutoGroupNames,
            maxAutoGroups
          )
        )
        setInitializedTarget(target)
      }
    } else {
      setSelectedCreateKind(activeKind)
      const createHasAuto =
        activeKind !== 'novelai' && allGroups.some((g) => g.value === 'auto')
      form.reset(
        getApiKeyFormDefaultValues(
          defaultUseAutoGroup && createHasAuto,
          activeKind
        )
      )
      setInitializedTarget(target)
    }
  }, [
    open,
    isUpdate,
    currentRow,
    form,
    activeKind,
    allGroups,
    isNovelAI,
    defaultUseAutoGroup,
    statusLoading,
    backendHasAuto,
    groupsFetched,
    groupsFetching,
    autoGroupsFetched,
    autoGroupsFetching,
    apiKeyData,
    apiKeyFetched,
    apiKeyFetching,
    availableAutoGroupNames,
    maxAutoGroups,
    initializedTarget,
  ])

  const formTarget =
    isUpdate && currentRow ? `update:${currentRow.id}` : 'create'
  const isFormInitialized = initializedTarget === formTarget
  const selectedGroup = form.watch('group')

  // Correct group after groups load for LLM keys only; never rewrite novelai keys to default.
  useEffect(() => {
    if (isNovelAI || groups.length === 0) return
    const currentGroup = selectedGroup
    if (currentGroup && !groups.some((g) => g.value === currentGroup)) {
      const fallback =
        groups.find((g) => g.value === 'default')?.value ??
        groups[0]?.value ??
        ''
      form.setValue('group', fallback)
      if (currentGroup === 'auto') {
        form.setValue('auto_groups', [])
        form.setValue('auto_groups_mode', 'inherit')
        form.setValue('cross_group_retry', false)
      }
    }
  }, [isNovelAI, groups, form, selectedGroup])

  const onSubmit = async (data: ApiKeyFormValues) => {
    setIsSubmitting(true)
    try {
      const basePayload = transformFormDataToPayload(data)

      if (isUpdate && currentRow) {
        const result = await updateApiKey({
          ...basePayload,
          id: currentRow.id,
        })
        if (result.success) {
          toast.success(t(SUCCESS_MESSAGES.API_KEY_UPDATED))
          onOpenChange(false)
          triggerRefresh()
        } else {
          handleServerError(result, t(ERROR_MESSAGES.UPDATE_FAILED))
        }
      } else {
        // Create mode - handle batch creation
        const count = data.tokenCount || 1
        let successCount = 0

        for (let i = 0; i < count; i++) {
          const result = await createApiKey({
            ...basePayload,
            name:
              i === 0 && data.name
                ? data.name
                : `${data.name || 'default'}-${Math.random().toString(36).slice(2, 8)}`,
          })
          if (result.success) {
            successCount++
          } else {
            handleServerError(result, t(ERROR_MESSAGES.CREATE_FAILED))
            break
          }
        }

        if (successCount > 0) {
          toast.success(
            t('Successfully created {{count}} API Key(s)', {
              count: successCount,
            })
          )
          onOpenChange(false)
          if (data.key_kind !== activeKind && onKeyKindChange) {
            onKeyKindChange(data.key_kind)
          }
          triggerRefresh()
        }
      }
    } catch (error) {
      handleServerError(error, t(ERROR_MESSAGES.UNEXPECTED))
    } finally {
      setIsSubmitting(false)
    }
  }

  const onInvalid: SubmitErrorHandler<ApiKeyFormValues> = () => {
    toast.error(t('Please fix the highlighted fields before saving'))
  }

  const handleSetExpiry = (months: number, days: number, hours: number) => {
    if (months === 0 && days === 0 && hours === 0) {
      form.setValue('expired_time', null)
      return
    }

    const now = new Date()
    now.setMonth(now.getMonth() + months)
    now.setDate(now.getDate() + days)
    now.setHours(now.getHours() + hours)

    form.setValue('expired_time', now)
  }

  const { meta: currencyMeta } = getCurrencyDisplay()
  const currencyLabel = getCurrencyLabel()
  const tokensOnly = currencyMeta.kind === 'tokens'
  const quotaLabel = t('Quota ({{currency}})', { currency: currencyLabel })
  let quotaPlaceholder = t('Enter quota in {{currency}}', {
    currency: currencyLabel,
  })
  let quotaDescription = t('Enter the quota amount in {{currency}}', {
    currency: currencyLabel,
  })
  if (tokensOnly) {
    quotaPlaceholder = t('Enter quota in tokens')
    quotaDescription = t('Enter the quota amount in tokens')
  }
  const autoGroupsMode = form.watch('auto_groups_mode')
  const unlimitedQuota = form.watch('unlimited_quota')
  const isPublicPool = form.watch('is_public_pool')
  const poolQuotaPercent = form.watch('pool_quota_percent') ?? 0
  const remainQuotaDollars = form.watch('remain_quota_dollars') ?? 0
  const currentUsedQuota = isUpdate ? (apiKeyData?.data?.used_quota ?? 0) : 0
  const currentPoolUsedQuota = isUpdate
    ? (apiKeyData?.data?.pool_used_quota ?? 0)
    : 0
  const previewRemainQuota = unlimitedQuota
    ? 0
    : Math.max(0, parseQuotaFromDollars(remainQuotaDollars || 0))
  const previewTotalQuota = previewRemainQuota + Math.max(0, currentUsedQuota)
  const formatPreviewQuota = (quota: number) => formatQuotaWithCurrency(quota)
  const previewBounded = poolQuotaPercent > 0 && poolQuotaPercent < 100
  const previewBudgetQuota = previewBounded
    ? Math.floor((previewTotalQuota * poolQuotaPercent) / 100)
    : previewTotalQuota
  const previewReservedQuota = Math.max(
    0,
    previewTotalQuota - previewBudgetQuota
  )
  const previewPoolAvailableQuota = Math.min(
    Math.max(0, previewBudgetQuota - Math.max(0, currentPoolUsedQuota)),
    previewRemainQuota
  )

  const handleCreateKindChange = (value: string | null) => {
    if (isUpdate || (value !== 'llm' && value !== 'novelai')) return
    if (value === selectedCreateKind) return
    setSelectedCreateKind(value)
    form.setValue('key_kind', value, { shouldDirty: true })
    if (value === 'novelai') {
      form.setValue('group', 'novelai', { shouldDirty: true })
      form.setValue('public_pool_type', 'novelai', { shouldDirty: true })
      form.setValue('unlimited_quota', true, { shouldDirty: true })
      form.setValue('remain_quota_dollars', 0, { shouldDirty: true })
      form.setValue('pool_daily_cap_dollars', undefined, { shouldDirty: true })
      form.setValue('pool_hourly_cap_dollars', undefined, { shouldDirty: true })
      form.setValue('allow_user_quota_query', false, { shouldDirty: true })
      form.setValue('auto_groups', [], { shouldDirty: true })
      form.setValue('auto_groups_mode', 'inherit', { shouldDirty: true })
      form.setValue('cross_group_retry', false, { shouldDirty: true })
      return
    }
    const llmHasAuto = allGroups.some((g) => g.value === 'auto')
    const useAuto = defaultUseAutoGroup && llmHasAuto
    const defaultLLMGroup =
      allGroups.find((g) => g.value === 'default')?.value ??
      allGroups.find((g) => g.value.toLowerCase() !== 'novelai')?.value ??
      ''
    form.setValue('group', useAuto ? 'auto' : defaultLLMGroup, {
      shouldDirty: true,
    })
    form.setValue('public_pool_type', 'llm', { shouldDirty: true })
    form.setValue('cross_group_retry', useAuto, { shouldDirty: true })
  }

  let keyTypeLabel = 'LLM (sk-)'
  if (isNovelAI) {
    keyTypeLabel =
      isUpdate && currentRow?.key_prefix === 'sk-'
        ? t('NovelAI (legacy sk-)')
        : 'NovelAI (nai-)'
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        className={sideDrawerContentClassName('max-w-none sm:!max-w-[620px]')}
      >
        <SheetHeader className={sideDrawerHeaderClassName()}>
          <SheetTitle>
            {isUpdate ? t('Update API Key') : t('Create API Key')}
          </SheetTitle>
          <SheetDescription>
            {isUpdate
              ? t('Update the API key by providing necessary info.')
              : t('Add a new API key by providing necessary info.')}
          </SheetDescription>
        </SheetHeader>
        <Form {...form}>
          <form
            id='api-key-form'
            onSubmit={form.handleSubmit(onSubmit, onInvalid)}
            aria-busy={!isFormInitialized}
            inert={!isFormInitialized || isSubmitting ? true : undefined}
            className={sideDrawerFormClassName('gap-5')}
          >
            <SideDrawerSection>
              <SideDrawerSectionHeader
                title={t('Basic Information')}
                description={t('Set API key basic information')}
                icon={<KeyRound className='size-4' />}
                iconTone='info'
              />
              <FormItem>
                <FormLabel htmlFor='api-key-type'>{t('Key Type')}</FormLabel>
                {isUpdate ? (
                  <FormControl>
                    <Input
                      id='api-key-type'
                      readOnly
                      disabled
                      value={keyTypeLabel}
                    />
                  </FormControl>
                ) : (
                  <Select
                    value={effectiveKeyKind}
                    onValueChange={handleCreateKindChange}
                  >
                    <FormControl>
                      <SelectTrigger id='api-key-type' className='w-full'>
                        <SelectValue>{keyTypeLabel}</SelectValue>
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      <SelectItem value='llm'>LLM (sk-)</SelectItem>
                      <SelectItem value='novelai'>NovelAI (nai-)</SelectItem>
                    </SelectContent>
                  </Select>
                )}
                <FormDescription>
                  {t('API key type and prefix are permanent after creation.')}
                </FormDescription>
              </FormItem>

              <FormField
                control={form.control}
                name='name'
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('Name')}</FormLabel>
                    <FormControl>
                      <Input {...field} placeholder={t('Enter a name')} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name='group'
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('Group')}</FormLabel>
                    <FormControl>
                      {isNovelAI ? (
                        <Input readOnly disabled value='novelai' />
                      ) : (
                        <ApiKeyGroupCombobox
                          options={groups}
                          value={field.value}
                          onValueChange={(group) => {
                            field.onChange(group)
                            if (group === 'auto') {
                              form.setValue('cross_group_retry', true, {
                                shouldDirty: true,
                              })
                              return
                            }
                            form.setValue('cross_group_retry', false, {
                              shouldDirty: true,
                            })
                          }}
                          placeholder={t('Select a group')}
                        />
                      )}
                    </FormControl>
                    {novelAIGroupMissing ? (
                      <p className='text-destructive text-xs'>
                        {t(
                          'The novelai group is not configured or unavailable for your account.'
                        )}
                      </p>
                    ) : null}
                    <FormMessage />
                  </FormItem>
                )}
              />

              {!isNovelAI && selectedGroup === 'auto' && (
                <FormField
                  control={form.control}
                  name='auto_groups'
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t('Auto group order')}</FormLabel>
                      <FormDescription>
                        {t(
                          'Choose and order the groups this API key will try.'
                        )}
                      </FormDescription>
                      <FormControl>
                        <AutoGroupOrderEditor
                          value={field.value}
                          mode={autoGroupsMode}
                          options={groups}
                          globalOptions={globalAutoGroupOptions}
                          maxCount={maxAutoGroups}
                          onChange={(value) => {
                            form.setValue('auto_groups_mode', value.mode, {
                              shouldDirty: true,
                              shouldValidate: false,
                            })
                            form.setValue(
                              'auto_groups',
                              value.groups.slice(0, maxAutoGroups),
                              {
                                shouldDirty: true,
                                shouldValidate: true,
                              }
                            )
                          }}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              )}

              {!isNovelAI && selectedGroup === 'auto' && (
                <FormField
                  control={form.control}
                  name='cross_group_retry'
                  render={({ field }) => (
                    <FormItem className={sideDrawerSwitchItemClassName()}>
                      <div className='flex flex-col gap-0.5'>
                        <FormLabel className='text-sm'>
                          {t('Cross-group retry')}
                        </FormLabel>
                        <FormDescription className='line-clamp-2 text-xs sm:line-clamp-none'>
                          {t(
                            'When enabled, if channels in the current group fail, it will try channels in the next group in order.'
                          )}
                          <RelatedPolicyLink section='routing' />
                        </FormDescription>
                      </div>
                      <FormControl>
                        <Switch
                          checked={!!field.value}
                          onCheckedChange={field.onChange}
                        />
                      </FormControl>
                    </FormItem>
                  )}
                />
              )}

              <FormField
                control={form.control}
                name='expired_time'
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('Expiration Time')}</FormLabel>
                    <div className='grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center'>
                      <FormControl>
                        <DateTimePicker
                          value={field.value ?? undefined}
                          onChange={(date) => field.onChange(date ?? null)}
                          placeholder={t('Never expires')}
                          className='min-w-0 [&_input[type=time]]:w-24 sm:[&_input[type=time]]:w-32'
                        />
                      </FormControl>
                      <div className='grid grid-cols-4 gap-2 sm:flex'>
                        <Button
                          type='button'
                          variant='outline'
                          size='sm'
                          className='px-2 text-xs sm:px-3 sm:text-sm'
                          onClick={() => handleSetExpiry(0, 0, 0)}
                        >
                          {t('Never')}
                        </Button>
                        <Button
                          type='button'
                          variant='outline'
                          size='sm'
                          className='px-2 text-xs sm:px-3 sm:text-sm'
                          onClick={() => handleSetExpiry(1, 0, 0)}
                        >
                          {t('1 Month')}
                        </Button>
                        <Button
                          type='button'
                          variant='outline'
                          size='sm'
                          className='px-2 text-xs sm:px-3 sm:text-sm'
                          onClick={() => handleSetExpiry(0, 1, 0)}
                        >
                          {t('1 Day')}
                        </Button>
                        <Button
                          type='button'
                          variant='outline'
                          size='sm'
                          className='px-2 text-xs sm:px-3 sm:text-sm'
                          onClick={() => handleSetExpiry(0, 0, 1)}
                        >
                          {t('1 Hour')}
                        </Button>
                      </div>
                    </div>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {!isUpdate && (
                <FormField
                  control={form.control}
                  name='tokenCount'
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t('Quantity')}</FormLabel>
                      <FormControl>
                        <Input
                          {...field}
                          type='number'
                          min='1'
                          placeholder={t('Number of keys to create')}
                          onChange={(e) =>
                            field.onChange(
                              Number.parseInt(e.target.value, 10) || 1
                            )
                          }
                        />
                      </FormControl>
                      <FormDescription>
                        {t(
                          'Create multiple API keys at once (random suffix will be added to names)'
                        )}
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              )}
            </SideDrawerSection>

            <SideDrawerSection>
              <SideDrawerSectionHeader
                title={isNovelAI ? t('Limits') : t('Quota Settings')}
                description={
                  isNovelAI
                    ? t(
                        'NovelAI keys do not use currency quota billing and follow upstream Opus / Anlas.'
                      )
                    : t('Set quota amount and limits')
                }
                icon={<WalletCards className='size-4' />}
                iconTone='success'
              />
              {isNovelAI && !isPublicPool ? (
                <p className='text-muted-foreground rounded-md border px-3 py-2 text-xs'>
                  {t(
                    'NovelAI balances are tracked upstream via Opus percentage and Anlas points, never in USD.'
                  )}
                </p>
              ) : null}
              {!isNovelAI && !unlimitedQuota && (
                <FormField
                  control={form.control}
                  name='remain_quota_dollars'
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{quotaLabel}</FormLabel>
                      <FormControl>
                        <Input
                          {...field}
                          type='number'
                          step={tokensOnly ? 1 : 0.01}
                          placeholder={quotaPlaceholder}
                          onChange={(e) =>
                            field.onChange(
                              Number.parseFloat(e.target.value) || 0
                            )
                          }
                        />
                      </FormControl>
                      <FormDescription>{quotaDescription}</FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              )}

              {!isNovelAI && (
                <FormField
                  control={form.control}
                  name='unlimited_quota'
                  render={({ field }) => (
                    <FormItem className={sideDrawerSwitchItemClassName()}>
                      <div className='flex flex-col gap-0.5'>
                        <FormLabel className='text-sm'>
                          {t('Unlimited Quota')}
                        </FormLabel>
                        <FormDescription className='text-xs'>
                          {t('Enable unlimited quota for this API key')}
                        </FormDescription>
                      </div>
                      <FormControl>
                        <Switch
                          checked={field.value}
                          onCheckedChange={field.onChange}
                        />
                      </FormControl>
                    </FormItem>
                  )}
                />
              )}

              {isPublicPool && (
                <>
                  <FormField
                    control={form.control}
                    name='public_pool_type'
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t('Public key type')}</FormLabel>
                        <Select
                          value={effectiveKeyKind}
                          disabled
                          onValueChange={(value) => {
                            if (value === 'llm' || value === 'novelai') {
                              field.onChange(value)
                            }
                          }}
                        >
                          <FormControl>
                            <SelectTrigger className='w-full'>
                              <SelectValue />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            <SelectItem value='llm'>{t('LLM')}</SelectItem>
                            <SelectItem value='novelai'>
                              {t('NovelAI')}
                            </SelectItem>
                          </SelectContent>
                        </Select>
                        <FormDescription>
                          {isNovelAI
                            ? t('Locked to the NovelAI image pool (/novelai).')
                            : t('Locked to the LLM public pool (/balance/llm).')}
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  {isNovelAI ? (
                    <div className='bg-background/60 space-y-4 rounded-md border p-3'>
                      <NovelAIPoolPolicyFields
                        namePrefix='novelai_pool_policy.'
                        showDailyPoolCaps={false}
                        showInListLabel={t('Visible')}
                      />
                    </div>
                  ) : (
                    <>
                      <FormField
                        control={form.control}
                        name='pool_quota_percent'
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel>{t('Public quota share (%)')}</FormLabel>
                            <FormControl>
                              <Input
                                type='number'
                                min={0}
                                max={100}
                                step={1}
                                placeholder='100'
                                value={field.value ?? 0}
                                onChange={(e) => {
                                  const parsed = Number.parseInt(
                                    e.target.value,
                                    10
                                  )
                                  const clamped = Number.isNaN(parsed)
                                    ? 0
                                    : Math.min(100, Math.max(0, parsed))
                                  field.onChange(clamped)
                                }}
                              />
                            </FormControl>
                            <FormDescription>
                              {t(
                                'Percentage of total quota (remaining + used) allocated to the public pool; the rest stays reserved and unused by visitors. 0 or 100 shares the full key. Raising total quota updates the allocation automatically.'
                              )}
                            </FormDescription>
                            {!unlimitedQuota && (
                              <div className='bg-muted/40 text-muted-foreground mt-1 grid grid-cols-2 gap-x-4 gap-y-1 rounded-md border px-3 py-2 text-xs'>
                                <span>
                                  {t('Total quota')}:{' '}
                                  <span className='text-foreground font-medium'>
                                    {formatPreviewQuota(previewTotalQuota)}
                                  </span>
                                </span>
                                <span>
                                  {t('Public allocation')}:{' '}
                                  <span className='text-foreground font-medium'>
                                    {formatPreviewQuota(previewBudgetQuota)}
                                  </span>
                                </span>
                                <span>
                                  {t('Public used')}:{' '}
                                  <span className='text-foreground font-medium'>
                                    {formatPreviewQuota(currentPoolUsedQuota)}
                                  </span>
                                </span>
                                <span>
                                  {t('Public available')}:{' '}
                                  <span className='text-foreground font-medium'>
                                    {formatPreviewQuota(
                                      previewPoolAvailableQuota
                                    )}
                                  </span>
                                </span>
                                <span className='col-span-2'>
                                  {t('Reserved (not for public)')}:{' '}
                                  <span className='text-foreground font-medium'>
                                    {formatPreviewQuota(previewReservedQuota)}
                                  </span>
                                </span>
                              </div>
                            )}
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                      <FormField
                        control={form.control}
                        name='pool_daily_cap_dollars'
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel>
                              {t('Per-visitor daily limit')}
                            </FormLabel>
                            <FormControl>
                              <Input
                                type='number'
                                min={0}
                                step={tokensOnly ? 1 : 0.01}
                                placeholder={t('Default')}
                                value={field.value ?? ''}
                                onChange={(e) =>
                                  field.onChange(
                                    e.target.value === ''
                                      ? undefined
                                      : Number.parseFloat(e.target.value) || 0
                                  )
                                }
                              />
                            </FormControl>
                            <FormDescription>
                              {t(
                                'Most each visitor key may use per day (resets at 00:00 UTC+8). Leave empty to use the default.'
                              )}
                            </FormDescription>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                      <FormField
                        control={form.control}
                        name='pool_hourly_cap_dollars'
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel>
                              {t('Per-visitor hourly limit')}
                            </FormLabel>
                            <FormControl>
                              <Input
                                type='number'
                                min={0}
                                step={tokensOnly ? 1 : 0.01}
                                placeholder={t('Default')}
                                value={field.value ?? ''}
                                onChange={(e) =>
                                  field.onChange(
                                    e.target.value === ''
                                      ? undefined
                                      : Number.parseFloat(e.target.value) || 0
                                  )
                                }
                              />
                            </FormControl>
                            <FormDescription>
                              {t(
                                'Most each visitor key may use per hour, to stop quick drains. Leave empty to use 40% of the daily limit. Changes apply to existing visitor keys immediately.'
                              )}
                            </FormDescription>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    </>
                  )}
                  <FormField
                    control={form.control}
                    name='pool_daily_cap_count'
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t('Per-visitor daily request limit')}</FormLabel>
                        <FormControl>
                          <Input
                            type='number'
                            min={0}
                            step={1}
                            placeholder={t('Unlimited')}
                            value={field.value ?? ''}
                            onChange={(e) =>
                              field.onChange(
                                e.target.value === ''
                                  ? undefined
                                  : Math.max(0, Math.trunc(Number(e.target.value) || 0))
                              )
                            }
                          />
                        </FormControl>
                        <FormDescription>
                          {t(
                            'Most requests each visitor key may send per day (resets at 00:00 UTC+8), regardless of cost. Leave empty for no limit.'
                          )}
                        </FormDescription>
                        <FormMessage />
                      </FormItem>                    )}
                  />
                  <FormField
                    control={form.control}
                    name='pool_daily_cap_images'
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t('Per-visitor daily image limit')}</FormLabel>
                        <FormControl>
                          <Input
                            type='number'
                            min={0}
                            step={1}
                            placeholder={t('Unlimited')}
                            value={field.value ?? ''}
                            onChange={(e) =>
                              field.onChange(
                                e.target.value === ''
                                  ? undefined
                                  : Math.max(0, Math.trunc(Number(e.target.value) || 0))
                              )
                            }
                          />
                        </FormControl>
                        <FormDescription>
                          {t(
                            'Most images each visitor key may generate per day (resets at 00:00 UTC+8). Leave empty for no limit.'
                          )}
                        </FormDescription>
                        <FormMessage />
                      </FormItem>                    )}
                  />
                </>
              )}
            </SideDrawerSection>

            <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
              <SideDrawerSection>
                <CollapsibleTrigger
                  render={
                    <button
                      type='button'
                      className='hover:bg-muted/40 flex w-full items-center gap-3 rounded-md py-1.5 text-left transition-colors'
                    />
                  }
                >
                  <SideDrawerSectionHeader
                    className='flex-1'
                    title={t('Advanced Settings')}
                    description={t('Set API key access restrictions')}
                    icon={<Settings2 className='size-4' />}
                  />
                  <ChevronDown
                    className={cn(
                      'text-muted-foreground size-4 shrink-0 transition-transform',
                      advancedOpen && 'rotate-180'
                    )}
                  />
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <div className='flex flex-col gap-4 pt-2'>
                    <FormField
                      control={form.control}
                      name='model_limits'
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>{t('Model Limits')}</FormLabel>
                          <FormControl>
                            <MultiSelect
                              options={models.map((m) => ({
                                label: m,
                                value: m,
                              }))}
                              selected={field.value}
                              onChange={field.onChange}
                              placeholder={t(
                                'Select models (empty for allow all)'
                              )}
                            />
                          </FormControl>
                          <FormDescription>
                            {t('Limit which models can be used with this key')}
                          </FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />

                    <FormField
                      control={form.control}
                      name='allow_ips'
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>
                            {t('IP Whitelist (supports CIDR)')}
                          </FormLabel>
                          <FormControl>
                            <Textarea
                              {...field}
                              className='min-h-20 resize-none'
                              placeholder={t(
                                'One IP per line (empty for no restriction)'
                              )}
                              rows={3}
                            />
                          </FormControl>
                          <FormDescription>
                            {t(
                              'Do not over-trust this feature. IP may be spoofed. Please use with nginx, CDN and other gateways.'
                            )}
                          </FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />

                    {!isNovelAI && (
                      <FormField
                        control={form.control}
                        name='allow_user_quota_query'
                        render={({ field }) => (
                          <FormItem className={sideDrawerSwitchItemClassName()}>
                            <div className='flex flex-col gap-0.5'>
                              <FormLabel className='text-sm'>
                                {t('Allow querying user quota')}
                              </FormLabel>
                              <FormDescription className='text-xs'>
                                {t(
                                  "When enabled, this API key can be used to check your account's remaining and used quota."
                                )}
                              </FormDescription>
                            </div>
                            <FormControl>
                              <Switch
                                checked={field.value}
                                onCheckedChange={field.onChange}
                              />
                            </FormControl>
                          </FormItem>
                        )}
                      />
                    )}

                    <FormField
                      control={form.control}
                      name='is_public_pool'
                      render={({ field }) => (
                        <FormItem className={sideDrawerSwitchItemClassName()}>
                          <div className='flex flex-col gap-0.5'>
                            <FormLabel className='text-sm'>
                              {t('Public key')}
                            </FormLabel>
                            <FormDescription className='text-xs'>
                              {isNovelAI
                                ? t(
                                    'Visitors can claim their own daily-capped NovelAI keys on /novelai. Limits are controlled by daily image/request counts and upstream Opus / Anlas; administrators only.'
                                  )
                                : t(
                                    'Visitors can claim their own capped keys from this key on the public balance page. Their usage is charged to this key. Requires a quota limit; administrators only.'
                                  )}
                            </FormDescription>
                          </div>
                          <FormControl>
                            <Switch
                              checked={field.value}
                              onCheckedChange={field.onChange}
                            />
                          </FormControl>
                        </FormItem>
                      )}
                    />
                  </div>
                </CollapsibleContent>
              </SideDrawerSection>
            </Collapsible>
          </form>
        </Form>
        <SheetFooter className={sideDrawerFooterClassName()}>
          <SheetClose
            render={<Button variant='outline' className='w-full sm:w-auto' />}
          >
            {t('Close')}
          </SheetClose>
          <Button
            type='button'
            onClick={form.handleSubmit(onSubmit, onInvalid)}
            disabled={!isFormInitialized || isSubmitting || novelAIGroupMissing}
            className='w-full sm:w-auto'
          >
            {isSubmitting ? t('Saving...') : t('Save changes')}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}
