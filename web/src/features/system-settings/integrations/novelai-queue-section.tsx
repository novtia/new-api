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
import { useMemo } from 'react'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import * as z from 'zod'

import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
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
import { Switch } from '@/components/ui/switch'

import {
  SettingsForm,
  SettingsSwitchContent,
  SettingsSwitchItem,
} from '../components/settings-form-layout'
import { SettingsPageFormActions } from '../components/settings-page-context'
import { SettingsSection } from '../components/settings-section'
import { useResetForm } from '../hooks/use-reset-form'
import { useSystemOptions } from '../hooks/use-system-options'
import { useUpdateOption } from '../hooks/use-update-option'

const OPTION_KEY = 'NovelAIQueueConfig'

const queueSchema = z.object({
  concurrency_per_key: z.number().int().min(1).max(3),
  delay_min_sec: z.number().int().min(0).max(120),
  delay_max_sec: z.number().int().min(0).max(180),
  max_queue_size: z.number().int().min(0).max(200),
  max_queue_wait_sec: z.number().int().min(10).max(300),
  apply_to_all_keys: z.boolean(),
})

type QueueFormValues = z.infer<typeof queueSchema>

const DEFAULT_VALUES: QueueFormValues = {
  concurrency_per_key: 1,
  delay_min_sec: 8,
  delay_max_sec: 30,
  max_queue_size: 32,
  max_queue_wait_sec: 90,
  apply_to_all_keys: false,
}

function parseQueueConfig(raw?: string): QueueFormValues {
  if (!raw?.trim()) return DEFAULT_VALUES
  try {
    const parsed = JSON.parse(raw) as Partial<QueueFormValues>
    const result = queueSchema.safeParse({ ...DEFAULT_VALUES, ...parsed })
    return result.success ? result.data : DEFAULT_VALUES
  } catch {
    return DEFAULT_VALUES
  }
}

export function NovelAIQueueSection() {
  const { t } = useTranslation()
  const optionsQuery = useSystemOptions()
  const updateOption = useUpdateOption()

  const defaultValues = useMemo(() => {
    const item = optionsQuery.data?.data?.find((opt) => opt.key === OPTION_KEY)
    return parseQueueConfig(item?.value)
  }, [optionsQuery.data])

  const form = useForm<QueueFormValues>({
    resolver: zodResolver(queueSchema),
    defaultValues,
  })

  useResetForm(form, defaultValues)

  const onSubmit = async (values: QueueFormValues) => {
    const normalized: QueueFormValues =
      values.delay_min_sec > values.delay_max_sec
        ? {
            ...values,
            delay_min_sec: values.delay_max_sec,
            delay_max_sec: values.delay_min_sec,
          }
        : values
    await updateOption.mutateAsync({
      key: OPTION_KEY,
      value: JSON.stringify(normalized),
    })
  }

  if (optionsQuery.isLoading) {
    return (
      <SettingsSection title={t('NovelAI Queue')}>
        <LoadingState inline size='sm' message={t('Loading...')} />
      </SettingsSection>
    )
  }

  if (optionsQuery.isError) {
    return (
      <SettingsSection title={t('NovelAI Queue')}>
        <ErrorState
          title={t('Failed to load NovelAI queue settings')}
          onRetry={() => void optionsQuery.refetch()}
        />
      </SettingsSection>
    )
  }

  return (
    <SettingsSection title={t('NovelAI Queue')}>
      <Form {...form}>
        <SettingsForm onSubmit={form.handleSubmit(onSubmit)} autoComplete='off'>
          <SettingsPageFormActions
            onSave={form.handleSubmit(onSubmit)}
            isSaving={updateOption.isPending}
            saveLabel='Save queue settings'
          />
          <FormField
            control={form.control}
            name='concurrency_per_key'
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t('Concurrency per official channel')}</FormLabel>
                <FormControl>
                  <Input
                    type='number'
                    min={1}
                    max={3}
                    step={1}
                    value={field.value}
                    onChange={(e) =>
                      field.onChange(
                        Math.min(
                          3,
                          Math.max(1, Math.trunc(Number(e.target.value) || 1))
                        )
                      )
                    }
                  />
                </FormControl>
                <FormDescription>
                  {t(
                    'Default 1 is safest for upstream limits. Contributed community keys stay fixed at 1 in-flight request so balance accounting stays exact. Takes effect immediately.'
                  )}
                </FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />

          <div className='grid grid-cols-1 gap-4 sm:grid-cols-2'>
            <FormField
              control={form.control}
              name='delay_min_sec'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Random delay min (s)')}</FormLabel>
                  <FormControl>
                    <Input
                      type='number'
                      min={0}
                      max={120}
                      step={1}
                      value={field.value}
                      onChange={(e) =>
                        field.onChange(
                          Math.min(
                            120,
                            Math.max(0, Math.trunc(Number(e.target.value) || 0))
                          )
                        )
                      }
                    />
                  </FormControl>
                  <FormDescription>
                    {t(
                      'Minimum random wait before the next queued request on the same account. Set both min and max to 0 to disable; equal values produce a fixed delay.'
                    )}
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name='delay_max_sec'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Random delay max (s)')}</FormLabel>
                  <FormControl>
                    <Input
                      type='number'
                      min={0}
                      max={180}
                      step={1}
                      value={field.value}
                      onChange={(e) =>
                        field.onChange(
                          Math.min(
                            180,
                            Math.max(0, Math.trunc(Number(e.target.value) || 0))
                          )
                        )
                      }
                    />
                  </FormControl>
                  <FormDescription>
                    {t(
                      'Maximum random wait in seconds. Redraws automatically to avoid repeating the previous millisecond interval; first request after 2s idle proceeds immediately.'
                    )}
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>

          <div className='grid grid-cols-1 gap-4 sm:grid-cols-2'>
            <FormField
              control={form.control}
              name='max_queue_size'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Max queue size')}</FormLabel>
                  <FormControl>
                    <Input
                      type='number'
                      min={0}
                      max={200}
                      step={1}
                      value={field.value}
                      onChange={(e) =>
                        field.onChange(
                          Math.min(
                            200,
                            Math.max(0, Math.trunc(Number(e.target.value) || 0))
                          )
                        )
                      }
                    />
                  </FormControl>
                  <FormDescription>
                    {t(
                      'Maximum pending requests allowed in the FIFO queue (0 disables queuing and rejects immediately when busy).'
                    )}
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name='max_queue_wait_sec'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Max queue wait (s)')}</FormLabel>
                  <FormControl>
                    <Input
                      type='number'
                      min={10}
                      max={300}
                      step={1}
                      value={field.value}
                      onChange={(e) =>
                        field.onChange(
                          Math.min(
                            300,
                            Math.max(
                              10,
                              Math.trunc(Number(e.target.value) || 90)
                            )
                          )
                        )
                      }
                    />
                  </FormControl>
                  <FormDescription>
                    {t(
                      'Keep at or below 90s for non-streaming requests behind Cloudflare to avoid 524 timeouts.'
                    )}
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>

          <FormField
            control={form.control}
            name='apply_to_all_keys'
            render={({ field }) => (
              <SettingsSwitchItem>
                <SettingsSwitchContent>
                  <FormLabel>{t('Apply queue to all NovelAI keys')}</FormLabel>
                  <FormDescription>
                    {t(
                      'When off, only public pool (nai-) visitor keys are queued and delayed. Read-only /user/subscription requests are never queued.'
                    )}
                  </FormDescription>
                </SettingsSwitchContent>
                <FormControl>
                  <Switch
                    checked={field.value}
                    onCheckedChange={field.onChange}
                  />
                </FormControl>
              </SettingsSwitchItem>
            )}
          />
        </SettingsForm>
      </Form>
    </SettingsSection>
  )
}
