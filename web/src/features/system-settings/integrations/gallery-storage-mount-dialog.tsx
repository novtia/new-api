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
import { useMutation } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { useEffect } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import * as z from 'zod'

import { Dialog } from '@/components/dialog'
import { Button } from '@/components/ui/button'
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
import { api } from '@/lib/api'
import { handleServerError } from '@/lib/handle-server-error'
import { requireServerSuccess } from '@/lib/server-error-message'

import { removeTrailingSlash } from './utils'

const BYTES_PER_GIB = 1024 ** 3

export type GalleryStorageMount = {
  id: string
  name: string
  backend: 'local' | 's3'
  enabled: boolean
  is_active: boolean
  endpoint?: string
  region?: string
  bucket?: string
  prefix?: string
  access_key_id?: string
  secret_configured: boolean
  max_total_bytes: number
  updated_at: number
}

export type GalleryStorageMountPayload = {
  name: string
  backend: 'local' | 's3'
  enabled: boolean
  is_active: boolean
  endpoint: string
  region: string
  bucket: string
  prefix: string
  access_key_id: string
  secret_key: string
  max_total_bytes: number
}

function bytesToGBString(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  const gib = bytes / BYTES_PER_GIB
  return Number.isInteger(gib) ? String(gib) : gib.toFixed(2)
}

function gbStringToBytes(raw: string): number {
  const trimmed = raw.trim()
  if (!trimmed) return 0
  const num = Number(trimmed)
  if (!Number.isFinite(num) || num <= 0) return 0
  return Math.round(num * BYTES_PER_GIB)
}

const createMountSchema = (
  backend: 'local' | 's3',
  secretConfigured: boolean,
  t: (key: string) => string
) =>
  z.object({
    name: z
      .string()
      .trim()
      .min(1, t('Enter a mount name'))
      .max(80, t('Mount name must be 80 characters or fewer')),
    endpoint: z.string().superRefine((value, ctx) => {
      if (backend !== 's3') return
      const trimmed = value.trim()
      if (!trimmed) {
        ctx.addIssue({
          code: 'custom',
          message: t('Enter an S3 endpoint URL'),
        })
        return
      }
      if (!/^https?:\/\//.test(trimmed)) {
        ctx.addIssue({
          code: 'custom',
          message: t('Provide a valid URL starting with http:// or https://'),
        })
      }
    }),
    region: z.string(),
    bucket: z.string().superRefine((value, ctx) => {
      if (backend !== 's3') return
      if (!value.trim()) {
        ctx.addIssue({
          code: 'custom',
          message: t('Enter a bucket name'),
        })
      }
    }),
    prefix: z.string(),
    access_key_id: z.string().superRefine((value, ctx) => {
      if (backend !== 's3') return
      if (!value.trim()) {
        ctx.addIssue({
          code: 'custom',
          message: t('Enter an Access Key ID'),
        })
      }
    }),
    secret_key: z.string().superRefine((value, ctx) => {
      if (backend !== 's3' || secretConfigured) return
      if (!value.trim()) {
        ctx.addIssue({
          code: 'custom',
          message: t('Enter a Secret Access Key'),
        })
      }
    }),
    max_total_gb: z.string().refine((value) => {
      const trimmed = value.trim()
      if (!trimmed) return true
      const num = Number(trimmed)
      return Number.isFinite(num) && num >= 0
    }, t('Enter a non-negative number')),
    enabled: z.boolean(),
    is_active: z.boolean(),
  })

type MountFormValues = z.infer<ReturnType<typeof createMountSchema>>

type GalleryStorageMountDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  mount: GalleryStorageMount | null
  isSaving: boolean
  onSave: (
    payload: GalleryStorageMountPayload,
    mountId: string | null
  ) => Promise<void>
}

function getDefaultValues(mount: GalleryStorageMount | null): MountFormValues {
  if (!mount) {
    return {
      name: '',
      endpoint: '',
      region: '',
      bucket: '',
      prefix: 'gallery',
      access_key_id: '',
      secret_key: '',
      max_total_gb: '100',
      enabled: true,
      is_active: false,
    }
  }
  return {
    name: mount.name,
    endpoint: mount.endpoint ?? '',
    region: mount.region ?? '',
    bucket: mount.bucket ?? '',
    prefix: mount.prefix ?? '',
    access_key_id: mount.access_key_id ?? '',
    secret_key: '',
    max_total_gb: bytesToGBString(mount.max_total_bytes),
    enabled: mount.enabled,
    is_active: mount.is_active,
  }
}

export function GalleryStorageMountDialog(
  props: GalleryStorageMountDialogProps
) {
  const { t } = useTranslation()
  const isEditing = props.mount !== null
  const backend: 'local' | 's3' = props.mount ? props.mount.backend : 's3'
  const secretConfigured = Boolean(props.mount?.secret_configured)
  const schema = createMountSchema(backend, secretConfigured, t)

  const form = useForm<MountFormValues>({
    resolver: zodResolver(schema),
    defaultValues: getDefaultValues(props.mount),
  })

  useEffect(() => {
    if (props.open) {
      form.reset(getDefaultValues(props.mount))
    }
  }, [props.open, props.mount, form])

  const enabled = useWatch({ control: form.control, name: 'enabled' })

  const testMutation = useMutation({
    mutationFn: async (values: MountFormValues) => {
      const res = await api.post('/api/option/gallery_storage/test', {
        mount_id: props.mount?.id ?? '',
        endpoint: removeTrailingSlash(values.endpoint),
        region: values.region.trim(),
        bucket: values.bucket.trim(),
        prefix: values.prefix.trim(),
        access_key_id: values.access_key_id.trim(),
        secret_key: values.secret_key.trim(),
      })
      return requireServerSuccess(res.data)
    },
    onSuccess: () => {
      toast.success(t('Object storage connection succeeded'))
    },
    onError: (error) => {
      handleServerError(error, t('Object storage connection failed'))
    },
  })

  const handleSubmit = form.handleSubmit(async (values) => {
    await props.onSave(
      {
        name: values.name.trim(),
        backend,
        enabled: values.is_active ? true : values.enabled,
        is_active: values.is_active,
        endpoint: removeTrailingSlash(values.endpoint),
        region: values.region.trim(),
        bucket: values.bucket.trim(),
        prefix: values.prefix.trim(),
        access_key_id: values.access_key_id.trim(),
        secret_key: values.secret_key.trim(),
        max_total_bytes: gbStringToBytes(values.max_total_gb),
      },
      props.mount?.id ?? null
    )
  })

  const title = isEditing ? t('Edit storage mount') : t('Add storage mount')
  const description =
    backend === 'local'
      ? t('Configure the display name and optional capacity cap for the server local disk.')
      : t('Mount an S3-compatible bucket. Blank secret keys keep the existing credential when editing.')
  const secretPlaceholder = secretConfigured
    ? t('Configured — leave blank to keep')
    : t('Enter secret access key')

  const formId = 'gallery-storage-mount-form'

  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={title}
      description={description}
      footer={
        <div className='flex w-full flex-wrap items-center justify-between gap-2'>
          <div>
            {backend === 's3' ? (
              <Button
                type='button'
                variant='outline'
                disabled={testMutation.isPending || props.isSaving}
                onClick={() => testMutation.mutate(form.getValues())}
              >
                {testMutation.isPending ? (
                  <Loader2 className='size-4 animate-spin' aria-hidden='true' />
                ) : null}
                {testMutation.isPending
                  ? t('Testing...')
                  : t('Test connection')}
              </Button>
            ) : null}
          </div>
          <div className='flex items-center gap-2'>
            <Button
              type='button'
              variant='outline'
              disabled={props.isSaving}
              onClick={() => props.onOpenChange(false)}
            >
              {t('Cancel')}
            </Button>
            <Button type='submit' form={formId} disabled={props.isSaving}>
              {props.isSaving ? (
                <Loader2 className='size-4 animate-spin' aria-hidden='true' />
              ) : null}
              {isEditing ? t('Save changes') : t('Add mount')}
            </Button>
          </div>
        </div>
      }
    >
      <Form {...form}>
        <form
          id={formId}
          onSubmit={handleSubmit}
          className='flex flex-col gap-4'
          autoComplete='off'
        >
          <FormField
            control={form.control}
            name='name'
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t('Mount name')}</FormLabel>
                <FormControl>
                  <Input
                    placeholder={
                      backend === 'local'
                        ? t('Local disk')
                        : t('e.g. Primary S3 (APAC)')
                    }
                    autoComplete='off'
                    {...field}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          {backend === 's3' ? (
            <>
              <FormField
                control={form.control}
                name='endpoint'
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('S3 Endpoint')}</FormLabel>
                    <FormControl>
                      <Input
                        type='url'
                        inputMode='url'
                        placeholder='https://s3.example.com'
                        autoComplete='off'
                        {...field}
                      />
                    </FormControl>
                    <FormDescription>
                      {t('Do not append the bucket name; path-style URLs are constructed automatically.')}
                    </FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <div className='grid grid-cols-1 gap-4 sm:grid-cols-2'>
                <FormField
                  control={form.control}
                  name='region'
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t('Region')}</FormLabel>
                      <FormControl>
                        <Input
                          placeholder='auto'
                          autoComplete='off'
                          {...field}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name='bucket'
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t('Bucket')}</FormLabel>
                      <FormControl>
                        <Input
                          placeholder='my-gallery-bucket'
                          autoComplete='off'
                          {...field}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              <div className='grid grid-cols-1 gap-4 sm:grid-cols-2'>
                <FormField
                  control={form.control}
                  name='prefix'
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t('Path prefix')}</FormLabel>
                      <FormControl>
                        <Input
                          placeholder='gallery'
                          autoComplete='off'
                          {...field}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name='max_total_gb'
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t('Total storage budget (GB)')}</FormLabel>
                      <FormControl>
                        <Input
                          type='number'
                          min={0}
                          step='1'
                          placeholder='100'
                          autoComplete='off'
                          {...field}
                        />
                      </FormControl>
                      <FormDescription>
                        {t('Leave empty or 0 to use the 100 GB default budget.')}
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              <FormField
                control={form.control}
                name='access_key_id'
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('Access Key ID')}</FormLabel>
                    <FormControl>
                      <Input autoComplete='off' {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name='secret_key'
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('Secret Access Key')}</FormLabel>
                    <FormControl>
                      <Input
                        type='password'
                        autoComplete='new-password'
                        placeholder={secretPlaceholder}
                        {...field}
                      />
                    </FormControl>
                    <FormDescription>
                      {t(
                        'Stored securely on the server and never returned to the browser. Leave blank to keep the existing secret.'
                      )}
                    </FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </>
          ) : (
            <FormField
              control={form.control}
              name='max_total_gb'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Total storage budget (GB)')}</FormLabel>
                  <FormControl>
                    <Input
                      type='number'
                      min={0}
                      step='1'
                      placeholder='0'
                      autoComplete='off'
                      {...field}
                    />
                  </FormControl>
                  <FormDescription>
                    {t('Leave empty or 0 to derive capacity from free disk space minus the safety reserve.')}
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
          )}

          <div className='border-border/70 flex flex-col gap-3 rounded-lg border p-3'>
            <FormField
              control={form.control}
              name='enabled'
              render={({ field }) => (
                <FormItem className='flex items-center justify-between gap-4 space-y-0'>
                  <div className='space-y-0.5'>
                    <FormLabel>{t('Enable mount')}</FormLabel>
                    <FormDescription>
                      {t('Disabled mounts are excluded from reads and uploads.')}
                    </FormDescription>
                  </div>
                  <FormControl>
                    <Switch
                      checked={field.value}
                      onCheckedChange={(checked) => {
                        field.onChange(checked)
                        if (!checked) {
                          form.setValue('is_active', false)
                        }
                      }}
                    />
                  </FormControl>
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name='is_active'
              render={({ field }) => (
                <FormItem className='flex items-center justify-between gap-4 space-y-0'>
                  <div className='space-y-0.5'>
                    <FormLabel>{t('Set as active write target')}</FormLabel>
                    <FormDescription>
                      {t('New uploads are written to this mount. Enabling this switches away from the previous active mount.')}
                    </FormDescription>
                  </div>
                  <FormControl>
                    <Switch
                      checked={field.value}
                      onCheckedChange={(checked) => {
                        field.onChange(checked)
                        if (checked && !enabled) {
                          form.setValue('enabled', true)
                        }
                      }}
                    />
                  </FormControl>
                </FormItem>
              )}
            />
          </div>
        </form>
      </Form>
    </Dialog>
  )
}
