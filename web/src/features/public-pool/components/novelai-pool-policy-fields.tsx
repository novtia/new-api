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
import { useFormContext } from 'react-hook-form'
import { useTranslation } from 'react-i18next'

import {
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
import { Separator } from '@/components/ui/separator'
import { Switch } from '@/components/ui/switch'

import { MAX_PIXEL_PRESETS } from '../lib/contribution-schema'

interface NovelAIPoolPolicyFieldsProps {
  namePrefix?: string
  showDailyPoolCaps?: boolean
  showInListLabel?: string
  showInListDescription?: string
}

export function NovelAIPoolPolicyFields({
  namePrefix = '',
  showDailyPoolCaps = true,
  showInListLabel,
  showInListDescription,
}: NovelAIPoolPolicyFieldsProps) {
  const { t } = useTranslation()
  const form = useFormContext()
  const fieldName = (name: string) => `${namePrefix}${name}`

  const allowUsageQuota = Boolean(form.watch(fieldName('allow_usage_quota')))
  const shareAllUsage = Boolean(form.watch(fieldName('share_all_usage')))
  const allowAnlas = Boolean(form.watch(fieldName('allow_anlas')))

  const handleAnlasToggle = (checked: boolean) => {
    form.setValue(fieldName('allow_anlas'), checked, { shouldDirty: true })
    if (!checked) {
      form.setValue(fieldName('allow_purchased_anlas'), false, {
        shouldDirty: true,
      })
      form.setValue(fieldName('allow_upscale'), false, { shouldDirty: true })
      form.setValue(fieldName('allow_encode_vibe'), false, {
        shouldDirty: true,
      })
      form.setValue(fieldName('allow_img2img'), false, { shouldDirty: true })
      form.setValue(fieldName('allow_references'), false, { shouldDirty: true })
      form.setValue(fieldName('allocated_anlas'), 0, { shouldDirty: true })
      form.setValue(fieldName('daily_anlas_cap'), 0, { shouldDirty: true })
      if (Number(form.getValues(fieldName('max_steps')) ?? 28) > 28) {
        form.setValue(fieldName('max_steps'), 28, { shouldDirty: true })
      }
      if (Number(form.getValues(fieldName('max_samples')) ?? 1) > 1) {
        form.setValue(fieldName('max_samples'), 1, { shouldDirty: true })
      }
    }
  }

  const handleUsageToggle = (checked: boolean) => {
    form.setValue(fieldName('allow_usage_quota'), checked, {
      shouldDirty: true,
    })
    if (!checked) {
      form.setValue(fieldName('allow_v5'), false, { shouldDirty: true })
    }
  }

  return (
    <div className='space-y-5'>
      <div className='space-y-3'>
        <h4 className='text-sm font-semibold'>
          {t('Opus / V5 Rolling Quota (%)')}
        </h4>
        <FormField
          control={form.control}
          name={fieldName('allow_usage_quota')}
          render={({ field }) => (
            <FormItem className='flex items-center justify-between gap-4'>
              <div>
                <FormLabel>{t('Allow rolling usage quota')}</FormLabel>
                <FormDescription className='text-xs'>
                  {t('Controls Opus / V5 usage percentage consumption.')}
                </FormDescription>
              </div>
              <FormControl>
                <Switch
                  checked={Boolean(field.value)}
                  onCheckedChange={handleUsageToggle}
                />
              </FormControl>
            </FormItem>
          )}
        />
        {allowUsageQuota && (
          <>
            <FormField
              control={form.control}
              name={fieldName('share_all_usage')}
              render={({ field }) => (
                <FormItem className='flex items-center justify-between gap-4'>
                  <FormLabel>
                    {t('Share all available usage above reserve')}
                  </FormLabel>
                  <FormControl>
                    <Switch
                      checked={Boolean(field.value)}
                      onCheckedChange={field.onChange}
                    />
                  </FormControl>
                </FormItem>
              )}
            />
            <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
              {!shareAllUsage && (
                <FormField
                  control={form.control}
                  name={fieldName('allocated_usage_percent')}
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t('Allocated usage cap (%)')}</FormLabel>
                      <FormControl>
                        <Input
                          type='number'
                          min={0}
                          max={100}
                          step={1}
                          value={field.value ?? 0}
                          onChange={(e) =>
                            field.onChange(Number(e.target.value) || 0)
                          }
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              )}
              <FormField
                control={form.control}
                name={fieldName('reserve_usage_percent')}
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('Reserve floor (%)')}</FormLabel>
                    <FormControl>
                      <Input
                        type='number'
                        min={0}
                        max={100}
                        step={1}
                        value={field.value ?? 0}
                        onChange={(e) =>
                          field.onChange(Number(e.target.value) || 0)
                        }
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>
          </>
        )}
      </div>

      <Separator />

      <div className='space-y-3'>
        <h4 className='text-sm font-semibold'>{t('Anlas Points')}</h4>
        <FormField
          control={form.control}
          name={fieldName('allow_anlas')}
          render={({ field }) => (
            <FormItem className='flex items-center justify-between gap-4'>
              <div>
                <FormLabel>{t('Allow Anlas spending')}</FormLabel>
                <FormDescription className='text-xs'>
                  {t(
                    'Off by default. Enables points-consuming features guarded by conservative cost checks.'
                  )}
                </FormDescription>
              </div>
              <FormControl>
                <Switch
                  checked={Boolean(field.value)}
                  onCheckedChange={handleAnlasToggle}
                />
              </FormControl>
            </FormItem>
          )}
        />
        {allowAnlas && (
          <>
            <FormField
              control={form.control}
              name={fieldName('allow_purchased_anlas')}
              render={({ field }) => (
                <FormItem className='flex items-center justify-between gap-4'>
                  <FormLabel>{t('Allow purchased Anlas points')}</FormLabel>
                  <FormControl>
                    <Switch
                      checked={Boolean(field.value)}
                      onCheckedChange={field.onChange}
                    />
                  </FormControl>
                </FormItem>
              )}
            />
            <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
              <FormField
                control={form.control}
                name={fieldName('allocated_anlas')}
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('Allocated Anlas cap')}</FormLabel>
                    <FormControl>
                      <Input
                        type='number'
                        min={0}
                        max={1_000_000}
                        value={field.value ?? 0}
                        onChange={(e) =>
                          field.onChange(
                            Math.trunc(Number(e.target.value) || 0)
                          )
                        }
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name={fieldName('reserve_anlas')}
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('Anlas reserve floor')}</FormLabel>
                    <FormControl>
                      <Input
                        type='number'
                        min={0}
                        max={1_000_000}
                        value={field.value ?? 0}
                        onChange={(e) =>
                          field.onChange(
                            Math.trunc(Number(e.target.value) || 0)
                          )
                        }
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>
          </>
        )}
      </div>

      <Separator />

      <div className='space-y-3'>
        <h4 className='text-sm font-semibold'>{t('Capabilities & Bounds')}</h4>
        <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
          <FormField
            control={form.control}
            name={fieldName('allow_v5')}
            render={({ field }) => (
              <FormItem className='flex items-center justify-between gap-2 rounded-md border px-3 py-2'>
                <FormLabel className='text-xs font-normal'>
                  {t('Allow V5 models')}
                </FormLabel>
                <FormControl>
                  <Switch
                    checked={Boolean(field.value)}
                    disabled={!allowUsageQuota}
                    onCheckedChange={field.onChange}
                  />
                </FormControl>
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name={fieldName('allow_img2img')}
            render={({ field }) => (
              <FormItem className='flex items-center justify-between gap-2 rounded-md border px-3 py-2'>
                <FormLabel className='text-xs font-normal'>
                  img2img / infill
                </FormLabel>
                <FormControl>
                  <Switch
                    checked={Boolean(field.value)}
                    disabled={!allowAnlas}
                    onCheckedChange={field.onChange}
                  />
                </FormControl>
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name={fieldName('allow_references')}
            render={({ field }) => (
              <FormItem className='flex items-center justify-between gap-2 rounded-md border px-3 py-2'>
                <FormLabel className='text-xs font-normal'>
                  {t('Vibe / References')}
                </FormLabel>
                <FormControl>
                  <Switch
                    checked={Boolean(field.value)}
                    disabled={!allowAnlas}
                    onCheckedChange={field.onChange}
                  />
                </FormControl>
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name={fieldName('allow_upscale')}
            render={({ field }) => (
              <FormItem className='flex items-center justify-between gap-2 rounded-md border px-3 py-2'>
                <FormLabel className='text-xs font-normal'>Upscale</FormLabel>
                <FormControl>
                  <Switch
                    checked={Boolean(field.value)}
                    disabled={!allowAnlas}
                    onCheckedChange={field.onChange}
                  />
                </FormControl>
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name={fieldName('allow_encode_vibe')}
            render={({ field }) => (
              <FormItem className='flex items-center justify-between gap-2 rounded-md border px-3 py-2'>
                <FormLabel className='text-xs font-normal'>
                  Encode Vibe
                </FormLabel>
                <FormControl>
                  <Switch
                    checked={Boolean(field.value)}
                    disabled={!allowAnlas}
                    onCheckedChange={field.onChange}
                  />
                </FormControl>
              </FormItem>
            )}
          />
        </div>
        <div className='grid grid-cols-1 gap-3 sm:grid-cols-3'>
          <FormField
            control={form.control}
            name={fieldName('max_pixels')}
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t('Max resolution')}</FormLabel>
                <Select
                  value={String(field.value ?? 832 * 1216)}
                  onValueChange={(value) => field.onChange(Number(value))}
                >
                  <FormControl>
                    <SelectTrigger className='w-full'>
                      <SelectValue />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    {MAX_PIXEL_PRESETS.map((preset) => (
                      <SelectItem
                        key={preset.value}
                        value={String(preset.value)}
                      >
                        {preset.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name={fieldName('max_steps')}
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t('Max steps')}</FormLabel>
                <FormControl>
                  <Input
                    type='number'
                    min={1}
                    max={allowAnlas ? 50 : 28}
                    value={field.value ?? 28}
                    onChange={(e) =>
                      field.onChange(Math.trunc(Number(e.target.value) || 28))
                    }
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name={fieldName('max_samples')}
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t('Max samples')}</FormLabel>
                <FormControl>
                  <Input
                    type='number'
                    min={1}
                    max={allowAnlas ? 4 : 1}
                    value={field.value ?? 1}
                    onChange={(e) =>
                      field.onChange(Math.trunc(Number(e.target.value) || 1))
                    }
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>
      </div>

      {showDailyPoolCaps && (
        <>
          <Separator />
          <div className='space-y-3'>
            <h4 className='text-sm font-semibold'>
              {t('Daily Limits (00:00 CST, 0 = unlimited)')}
            </h4>
            <div className='grid grid-cols-2 gap-3 sm:grid-cols-4'>
              <FormField
                control={form.control}
                name={fieldName('daily_usage_percent_cap')}
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className='text-xs'>
                      {t('Usage % / day')}
                    </FormLabel>
                    <FormControl>
                      <Input
                        type='number'
                        min={0}
                        max={100}
                        value={field.value ?? 0}
                        onChange={(e) =>
                          field.onChange(Number(e.target.value) || 0)
                        }
                      />
                    </FormControl>
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name={fieldName('daily_anlas_cap')}
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className='text-xs'>
                      {t('Anlas / day')}
                    </FormLabel>
                    <FormControl>
                      <Input
                        type='number'
                        min={0}
                        max={1_000_000}
                        disabled={!allowAnlas}
                        value={field.value ?? 0}
                        onChange={(e) =>
                          field.onChange(
                            Math.trunc(Number(e.target.value) || 0)
                          )
                        }
                      />
                    </FormControl>
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name={fieldName('daily_image_cap')}
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className='text-xs'>
                      {t('Images / day')}
                    </FormLabel>
                    <FormControl>
                      <Input
                        type='number'
                        min={0}
                        max={10_000}
                        value={field.value ?? 0}
                        onChange={(e) =>
                          field.onChange(
                            Math.trunc(Number(e.target.value) || 0)
                          )
                        }
                      />
                    </FormControl>
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name={fieldName('daily_request_cap')}
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className='text-xs'>
                      {t('Requests / day')}
                    </FormLabel>
                    <FormControl>
                      <Input
                        type='number'
                        min={0}
                        max={100_000}
                        value={field.value ?? 0}
                        onChange={(e) =>
                          field.onChange(
                            Math.trunc(Number(e.target.value) || 0)
                          )
                        }
                      />
                    </FormControl>
                  </FormItem>
                )}
              />
            </div>
          </div>
        </>
      )}

      <Separator />

      <div className='space-y-3'>
        <FormField
          control={form.control}
          name={fieldName('show_in_list')}
          render={({ field }) => (
            <FormItem className='flex items-center justify-between gap-4'>
              <div>
                <FormLabel>
                  {showInListLabel ??
                    t('Show my Discord name & avatar in roster')}
                </FormLabel>
                {showInListDescription && (
                  <FormDescription className='text-xs'>
                    {showInListDescription}
                  </FormDescription>
                )}
              </div>
              <FormControl>
                <Switch
                  checked={Boolean(field.value)}
                  onCheckedChange={field.onChange}
                />
              </FormControl>
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name={fieldName('note')}
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t('Note (optional)')}</FormLabel>
              <FormControl>
                <Input
                  {...field}
                  value={field.value ?? ''}
                  maxLength={120}
                  placeholder={t('Short message shown in public roster')}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      </div>
    </div>
  )
}
