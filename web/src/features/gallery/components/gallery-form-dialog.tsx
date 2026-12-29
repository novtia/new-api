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
import { useEffect } from 'react'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'

import { Dialog } from '@/components/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'

import type { GalleryCollection, GalleryVisibility } from '../types'

const galleryFormSchema = z.object({
  name: z.string().trim().min(1).max(40),
  description: z.string().trim().max(200),
  visibility: z.enum(['public', 'private']),
})

export type GalleryFormValues = z.infer<typeof galleryFormSchema>

interface GalleryFormDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  editing: GalleryCollection | null
  isSubmitting: boolean
  onSubmit: (values: GalleryFormValues) => void
}

export function GalleryFormDialog(props: GalleryFormDialogProps) {
  const { t } = useTranslation()
  const form = useForm<GalleryFormValues>({
    resolver: zodResolver(galleryFormSchema),
    defaultValues: {
      name: '',
      description: '',
      visibility: 'public',
    },
  })

  useEffect(() => {
    if (!props.open) return
    form.reset({
      name: props.editing?.name ?? '',
      description: props.editing?.description ?? '',
      visibility: props.editing?.visibility ?? 'public',
    })
  }, [props.open, props.editing, form])

  const selectedVisibility = form.watch('visibility')
  const switchingToPrivate =
    props.editing?.visibility === 'public' && selectedVisibility === 'private'

  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={props.editing ? t('Edit gallery') : t('New gallery')}
      contentClassName='sm:max-w-[420px]'
      footer={
        <>
          <Button
            type='button'
            variant='outline'
            size='sm'
            disabled={props.isSubmitting}
            onClick={() => props.onOpenChange(false)}
          >
            {t('Cancel')}
          </Button>
          <Button
            type='submit'
            form='gallery-form'
            size='sm'
            disabled={props.isSubmitting}
          >
            {props.editing ? t('Save') : t('Create')}
          </Button>
        </>
      }
    >
      <form
        id='gallery-form'
        onSubmit={form.handleSubmit(props.onSubmit)}
        className='grid gap-4'
      >
        <div className='grid gap-1.5'>
          <Label htmlFor='gal-name'>{t('Name')}</Label>
          <Input
            id='gal-name'
            maxLength={40}
            placeholder={t('e.g. Starlit Studies · V5')}
            {...form.register('name')}
          />
          {form.formState.errors.name ? (
            <p className='text-xs text-destructive'>
              {t('Gallery name must be between 1 and 40 characters')}
            </p>
          ) : null}
        </div>

        <div className='grid gap-1.5'>
          <Label htmlFor='gal-desc'>{t('Description (optional)')}</Label>
          <Textarea
            id='gal-desc'
            rows={2}
            maxLength={200}
            {...form.register('description')}
          />
        </div>

        <div className='grid gap-1.5'>
          <Label htmlFor='gal-vis'>{t('Visibility')}</Label>
          <Select
            value={selectedVisibility}
            onValueChange={(value) => {
              if (value === 'public' || value === 'private') {
                form.setValue('visibility', value as GalleryVisibility)
              }
            }}
          >
            <SelectTrigger id='gal-vis'>
              <SelectValue>
                {selectedVisibility === 'private'
                  ? t('Private (1 GB cap)')
                  : t('Public')}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='public'>{t('Public')}</SelectItem>
              <SelectItem value='private'>{t('Private (1 GB cap)')}</SelectItem>
            </SelectContent>
          </Select>
          {switchingToPrivate ? (
            <p className='text-xs text-muted-foreground'>
              {t(
                'Public artworks in this gallery will count toward your 1 GB private storage cap.'
              )}
            </p>
          ) : null}
        </div>
      </form>
    </Dialog>
  )
}
