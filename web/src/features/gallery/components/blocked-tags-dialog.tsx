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

import { Ban, Plus, X } from 'lucide-react'
import { useEffect, useState, type ClipboardEvent, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { EmptyState } from '@/components/empty-state'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'

import {
  GALLERY_MAX_BLOCKED_TAG_LENGTH,
  GALLERY_MAX_BLOCKED_TAGS,
} from '../constants'
import { mergeBlockedTags, parseBlockedTagInput } from '../lib/blocked-tags'

interface BlockedTagsDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  tags: string[]
  onSave: (tags: string[]) => void
}

export function BlockedTagsDialog(props: BlockedTagsDialogProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [draft, setDraft] = useState<string[]>([])
  const [inputValue, setInputValue] = useState('')
  const [feedback, setFeedback] = useState('')

  useEffect(() => {
    if (!props.open) return
    setDraft(props.tags)
    setInputValue('')
    setFeedback('')
  }, [props.open, props.tags])

  const applyRawInput = (raw: string): { tags: string[]; blocked: boolean } => {
    const incoming = parseBlockedTagInput(raw)
    if (incoming.length === 0) {
      return { tags: draft, blocked: false }
    }
    const result = mergeBlockedTags(draft, incoming)
    setDraft(result.tags)

    if (result.tooLong > 0) {
      setFeedback(
        t('Tags must be {{max}} characters or fewer', {
          max: formatNumber(GALLERY_MAX_BLOCKED_TAG_LENGTH, locale),
        })
      )
      return { tags: result.tags, blocked: true }
    }
    if (result.overflow > 0) {
      setFeedback(
        t('You can block up to {{max}} tags', {
          max: formatNumber(GALLERY_MAX_BLOCKED_TAGS, locale),
        })
      )
      return { tags: result.tags, blocked: true }
    }
    if (result.added === 0 && result.duplicates > 0) {
      setFeedback(t('Tag is already blocked'))
      return { tags: result.tags, blocked: false }
    }
    setFeedback('')
    return { tags: result.tags, blocked: false }
  }

  const handleAddSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const incoming = parseBlockedTagInput(inputValue)
    if (incoming.length === 0) return
    const { blocked } = applyRawInput(inputValue)
    if (!blocked || incoming.length > 1) {
      setInputValue('')
    }
  }

  const handlePaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData.getData('text')
    if (!/[,，\r\n]/.test(pasted)) return
    event.preventDefault()
    applyRawInput(pasted)
  }

  const handleRemove = (target: string) => {
    setDraft((prev) => prev.filter((tag) => tag !== target))
    setFeedback('')
  }

  const handleSave = () => {
    let nextTags = draft
    if (inputValue.trim()) {
      const outcome = applyRawInput(inputValue)
      if (outcome.blocked) return
      nextTags = outcome.tags
      setInputValue('')
    }
    props.onSave(nextTags)
    props.onOpenChange(false)
  }

  const hasFeedback = feedback.length > 0

  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={t('Manage blocked tags')}
      description={t(
        'Matches title, prompt, characters, and artist tags. Case-insensitive. Undesired prompts are ignored. Saved in this browser.'
      )}
      contentClassName='sm:max-w-[460px]'
      footer={
        <>
          <Button
            type='button'
            variant='outline'
            size='sm'
            onClick={() => props.onOpenChange(false)}
          >
            {t('Cancel')}
          </Button>
          <Button type='button' size='sm' onClick={handleSave}>
            {t('Save')}
          </Button>
        </>
      }
    >
      <div className='grid gap-4'>
        <form onSubmit={handleAddSubmit} className='grid gap-1.5'>
          <Label htmlFor='gallery-blocked-tag-input'>{t('Blocked tags')}</Label>
          <div className='flex items-center gap-2'>
            <Input
              id='gallery-blocked-tag-input'
              value={inputValue}
              onChange={(event) => {
                setInputValue(event.target.value)
                if (feedback) setFeedback('')
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && event.nativeEvent.isComposing) {
                  event.preventDefault()
                }
              }}
              onPaste={handlePaste}
              placeholder={t('Enter tag or comma-separated tags...')}
              aria-invalid={hasFeedback}
              aria-describedby={
                hasFeedback ? 'gallery-blocked-tag-feedback' : undefined
              }
            />
            <Button
              type='submit'
              variant='secondary'
              size='sm'
              disabled={!inputValue.trim()}
              className='shrink-0 gap-1'
            >
              <Plus className='size-3.5' aria-hidden='true' />
              {t('Add')}
            </Button>
          </div>
          {hasFeedback ? (
            <p
              id='gallery-blocked-tag-feedback'
              role='alert'
              className='text-xs text-destructive'
            >
              {feedback}
            </p>
          ) : null}
        </form>

        <div className='grid gap-2'>
          <div className='flex items-center justify-between text-xs text-muted-foreground'>
            <span>
              {t('{{count}} blocked', {
                count: formatNumber(draft.length, locale),
              })}
            </span>
            {draft.length > 0 ? (
              <Button
                type='button'
                variant='ghost'
                size='sm'
                onClick={() => {
                  setDraft([])
                  setFeedback('')
                }}
                className='h-6 px-2 text-xs text-muted-foreground hover:text-foreground'
              >
                {t('Clear all')}
              </Button>
            ) : null}
          </div>

          {draft.length === 0 ? (
            <EmptyState
              icon={Ban}
              title={t('No blocked tags')}
              description={t(
                'Add tags to hide matching artworks from the gallery.'
              )}
              bordered
              className='min-h-[148px] py-6'
            />
          ) : (
            <div className='max-h-56 overflow-y-auto rounded-md border border-border p-3'>
              <div className='flex flex-wrap gap-1.5'>
                {draft.map((tag) => (
                  <Badge
                    key={tag}
                    variant='secondary'
                    className='max-w-full gap-1 pr-1 font-mono text-xs font-normal'
                  >
                    <span className='truncate'>{tag}</span>
                    <Button
                      type='button'
                      variant='ghost'
                      size='icon-sm'
                      aria-label={t('Remove {{tag}}', { tag })}
                      onClick={() => handleRemove(tag)}
                      className='size-4 rounded-sm p-0 text-muted-foreground hover:bg-secondary-foreground/15 hover:text-foreground'
                    >
                      <X className='size-3' aria-hidden='true' />
                    </Button>
                  </Badge>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </Dialog>
  )
}
