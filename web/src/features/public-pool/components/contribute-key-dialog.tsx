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
import { useEffect, useMemo, useState } from 'react'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { Dialog } from '@/components/dialog'
import { PasswordInput } from '@/components/password-input'
import { RiskAcknowledgementDialog } from '@/components/risk-acknowledgement-dialog'
import { Turnstile } from '@/components/turnstile'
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
import { Separator } from '@/components/ui/separator'
import { handleServerError } from '@/lib/handle-server-error'

import { createContribution, updateContribution } from '../contribution-api'
import type {
  ContributionPolicyInput,
  MyContributionItem,
} from '../contribution-types'
import {
  getContributionFormSchema,
  getDefaultContributionValues,
  type ContributionFormValues,
} from '../lib/contribution-schema'
import { NovelAIPoolPolicyFields } from './novelai-pool-policy-fields'

interface ContributeKeyDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  editingItem?: MyContributionItem | null
  turnstileEnabled: boolean
  turnstileSiteKey: string
  onSaved: () => void
}

function buildPolicyPayload(
  values: ContributionFormValues
): ContributionPolicyInput {
  return {
    show_in_list: values.show_in_list,
    note: values.note.trim(),
    allow_usage_quota: values.allow_usage_quota,
    share_all_usage: values.share_all_usage,
    allocated_usage_percent: values.allocated_usage_percent,
    reserve_usage_percent: values.reserve_usage_percent,
    allow_anlas: values.allow_anlas,
    allow_purchased_anlas: values.allow_anlas
      ? values.allow_purchased_anlas
      : false,
    allocated_anlas: values.allow_anlas ? values.allocated_anlas : 0,
    reserve_anlas: values.reserve_anlas,
    daily_usage_percent_cap: values.daily_usage_percent_cap,
    daily_anlas_cap: values.allow_anlas ? values.daily_anlas_cap : 0,
    daily_image_cap: values.daily_image_cap,
    daily_request_cap: values.daily_request_cap,
    allow_v5: values.allow_usage_quota ? values.allow_v5 : false,
    allow_img2img: values.allow_anlas ? values.allow_img2img : false,
    allow_references: values.allow_anlas ? values.allow_references : false,
    allow_upscale: values.allow_anlas ? values.allow_upscale : false,
    allow_encode_vibe: values.allow_anlas ? values.allow_encode_vibe : false,
    max_pixels: values.max_pixels,
    max_steps: values.allow_anlas
      ? values.max_steps
      : Math.min(values.max_steps, 28),
    max_samples: values.allow_anlas ? values.max_samples : 1,
  }
}

export function ContributeKeyDialog(props: ContributeKeyDialogProps) {
  const { t } = useTranslation()
  const isEdit = Boolean(props.editingItem)
  const mode = isEdit ? 'edit' : 'create'
  const [submitting, setSubmitting] = useState(false)
  const [turnstileToken, setTurnstileToken] = useState('')
  const [turnstileReset, setTurnstileReset] = useState(0)
  const [pendingCreate, setPendingCreate] =
    useState<ContributionFormValues | null>(null)
  const [riskOpen, setRiskOpen] = useState(false)

  const schema = useMemo(
    () => getContributionFormSchema(t, mode),
    [t, mode]
  )
  const form = useForm<ContributionFormValues>({
    resolver: zodResolver(schema),
    defaultValues: getDefaultContributionValues(props.editingItem),
  })

  useEffect(() => {
    if (props.open && !riskOpen) {
      form.reset(getDefaultContributionValues(props.editingItem))
      setTurnstileToken('')
      return
    }
    if (!props.open && !riskOpen) {
      form.setValue('api_key', '')
      setTurnstileToken('')
      setPendingCreate(null)
    }
  }, [props.open, props.editingItem, riskOpen, form])

  const submitForm = async (values: ContributionFormValues) => {
    if (isEdit && props.editingItem) {
      setSubmitting(true)
      try {
        await updateContribution(
          props.editingItem.id,
          buildPolicyPayload(values)
        )
        toast.success(t('Contribution settings updated.'))
        props.onSaved()
        props.onOpenChange(false)
      } catch (error) {
        handleServerError(error, t('Failed to update contribution settings.'))
      } finally {
        setSubmitting(false)
      }
      return
    }

    if (props.turnstileEnabled && !turnstileToken) {
      toast.error(t('Please complete the verification widget first.'))
      return
    }

    // Close the main Dialog before opening RiskAcknowledgementDialog to avoid
    // stacking Base UI AlertDialog inside Dialog focus traps.
    setPendingCreate(values)
    props.onOpenChange(false)
    setRiskOpen(true)
  }

  const handleConfirmRisk = async () => {
    if (!pendingCreate) return
    setSubmitting(true)
    try {
      await createContribution(
        {
          api_key: (pendingCreate.api_key ?? '').trim(),
          ...buildPolicyPayload(pendingCreate),
        },
        props.turnstileEnabled ? turnstileToken : undefined
      )
      form.setValue('api_key', '')
      setPendingCreate(null)
      setTurnstileToken('')
      setRiskOpen(false)
      toast.success(t('Thank you! Your key is now contributing to the pool.'))
      props.onSaved()
    } catch (error) {
      setRiskOpen(false)
      props.onOpenChange(true)
      setTurnstileToken('')
      setTurnstileReset((prev) => prev + 1)
      handleServerError(error, t('Failed to add contributed key.'))
    } finally {
      setSubmitting(false)
    }
  }

  const handleRiskOpenChange = (open: boolean) => {
    setRiskOpen(open)
    if (!open && pendingCreate && !submitting) {
      // Return to form without wiping user policy choices.
      props.onOpenChange(true)
    }
  }

  const riskChecklist = [
    t(
      'I am providing a revocable NovelAI Persistent API Token (pst-...), not my account password.'
    ),
    t(
      'I understand this server stores the token encrypted with AES-256-GCM and decrypts it in memory when forwarding requests.'
    ),
    t(
      'I understand shared accounts carry upstream ToS risk and that Anlas spend uses conservative snapshot estimation.'
    ),
  ]

  return (
    <>
      <Dialog
        open={props.open}
        onOpenChange={props.onOpenChange}
        title={
          isEdit
            ? t('Edit Shared Pool Policy')
            : t('Contribute My NovelAI Key')
        }
        description={
          isEdit
            ? t(
                'Update quota caps, capabilities, and privacy settings without re-entering your token.'
              )
            : t(
                'Share unused Opus / V5 percentage or Anlas with community members using a revocable pst-... token.'
              )
        }
        contentClassName='sm:max-w-xl max-h-[85vh]'
        footer={
          <>
            <Button
              type='button'
              variant='outline'
              onClick={() => props.onOpenChange(false)}
              disabled={submitting}
            >
              {t('Cancel')}
            </Button>
            <Button
              type='button'
              onClick={form.handleSubmit(submitForm)}
              disabled={submitting}
            >
              {isEdit ? t('Save policy') : t('Review & submit')}
            </Button>
          </>
        }
      >
        <Form {...form}>
          <form
            className='space-y-5 px-1 pb-2'
            onSubmit={form.handleSubmit(submitForm)}
            autoComplete='off'
          >
            {!isEdit && (
              <FormField
                control={form.control}
                name='api_key'
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('NovelAI Persistent API Token')}</FormLabel>
                    <FormControl>
                      <PasswordInput
                        {...field}
                        value={field.value ?? ''}
                        placeholder='pst-...'
                        autoComplete='off'
                        spellCheck={false}
                        className='font-mono'
                      />
                    </FormControl>
                    <FormDescription>
                      {t(
                        'Stored encrypted server-side and cleared from this browser immediately on submit.'
                      )}
                    </FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}

            <Separator />

            <NovelAIPoolPolicyFields showDailyPoolCaps />

            {!isEdit && props.turnstileEnabled && (
              <div className='pt-2'>
                <Turnstile
                  siteKey={props.turnstileSiteKey}
                  onVerify={setTurnstileToken}
                  onExpire={() => setTurnstileToken('')}
                  onError={() => setTurnstileToken('')}
                  resetSignal={turnstileReset}
                />
              </div>
            )}
          </form>
        </Form>
      </Dialog>

      <RiskAcknowledgementDialog
        open={riskOpen}
        onOpenChange={handleRiskOpenChange}
        title={t('Confirm shared pool contribution')}
        description={t(
          'Please confirm each item below before adding your NovelAI token to the shared pool.'
        )}
        checklist={riskChecklist}
        confirmText={t('Confirm & contribute')}
        cancelText={t('Back to settings')}
        destructive={false}
        isLoading={submitting}
        onConfirm={() => {
          void handleConfirmRisk()
        }}
      />
    </>
  )
}
