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
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { TicketPercent } from 'lucide-react'
import { useId, useState } from 'react'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { z } from 'zod'

import { DateTimePicker } from '@/components/datetime-picker'
import { Dialog } from '@/components/dialog'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { MultiSelect } from '@/components/multi-select'
import { Button } from '@/components/ui/button'
import { Combobox } from '@/components/ui/combobox'
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldSet,
} from '@/components/ui/field'
import { Switch } from '@/components/ui/switch'
import { api } from '@/lib/api'
import { handleServerError } from '@/lib/handle-server-error'
import { requireServerSuccess } from '@/lib/server-error-message'

import { useCanEditModelPricing } from './api'
import { DisplayNameDialog } from './display-name-dialog'

const endpoint = '/api/option/model_pricing/half_price'
const ruleSchema = z.object({
  enabled: z.boolean(),
  reference: z.string(),
  groups: z.array(z.string()),
  expires_at: z.number().int().nonnegative(),
})
type Rule = z.infer<typeof ruleSchema>
type Settings = {
  rule: Omit<Rule, 'groups'> & { groups: string[] | null }
  candidates: Record<string, string[]>
}

export function HalfPriceDialog(props: { model: string }) {
  const { t } = useTranslation()
  const canEdit = useCanEditModelPricing()
  const [open, setOpen] = useState(false)
  if (!canEdit) return null
  return (
    <div className='mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3'>
      <div className='text-sm font-medium'>{t('Model display')}</div>
      <div className='flex flex-wrap gap-2'>
        <DisplayNameDialog model={props.model} />
        <Button
          variant='outline'
          type='button'
          size='sm'
          onClick={() => setOpen(true)}
        >
          <TicketPercent data-icon='inline-start' />
          {t('Configure half price')}
        </Button>
      </div>
      {open && (
        <HalfPriceSettings model={props.model} onClose={() => setOpen(false)} />
      )}
    </div>
  )
}

function HalfPriceSettings(props: { model: string; onClose: () => void }) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const params = { model: props.model }
  const options = useQuery({
    queryKey: ['model-half-price', props.model],
    queryFn: async () => {
      const res = await api.get<{ success: boolean; data: Settings }>(
        endpoint,
        { params }
      )
      return requireServerSuccess(res.data).data
    },
    refetchOnWindowFocus: false,
    gcTime: 0,
  })
  const save = useMutation({
    mutationFn: async (rule: Rule) => {
      const res = await api.put(endpoint, rule, { params })
      requireServerSuccess(res.data)
    },
    onError: (error) => handleServerError(error, t('Failed to update setting')),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['pricing'] })
      toast.success(t('Setting saved'))
      props.onClose()
    },
  })
  return (
    <Dialog
      open
      title={t('Promotion badge')}
      description={props.model}
      descriptionClassName='break-all'
      contentClassName='sm:max-w-lg'
      onOpenChange={(open) => {
        if (!open && !save.isPending) props.onClose()
      }}
    >
      {options.isPending && <LoadingState />}
      {options.isError && (
        <ErrorState
          description={options.error.message}
          onRetry={() => void options.refetch()}
        />
      )}
      {options.isSuccess && (
        <HalfPriceForm
          settings={options.data}
          onSave={save.mutate}
          saving={save.isPending}
          onClose={props.onClose}
        />
      )}
    </Dialog>
  )
}

function HalfPriceForm(props: {
  settings: Settings
  onSave: (value: Rule) => void
  saving: boolean
  onClose: () => void
}) {
  const { t } = useTranslation()
  const id = useId()
  const { rule, candidates } = props.settings
  const form = useForm<Rule>({
    defaultValues: { ...rule, groups: rule.groups ?? [] },
    resolver: zodResolver(ruleSchema),
  })
  const values = form.watch()
  const names = Object.keys(candidates).sort()
  const groups = Object.hasOwn(candidates, values.reference)
    ? candidates[values.reference]
    : []
  const matches =
    values.groups.length > 0 && values.groups.every((g) => groups.includes(g))
  const expired =
    values.expires_at > 0 && values.expires_at * 1000 <= Date.now()
  const invalid = values.enabled && (!matches || expired)
  return (
    <form
      onSubmit={(event) => {
        event.stopPropagation()
        void form.handleSubmit((data) => {
          if (!invalid) props.onSave(data)
        })(event)
      }}
    >
      <FieldSet disabled={props.saving}>
        <FieldGroup>
          <Field orientation='horizontal'>
            <FieldLabel htmlFor={id}>{t('Show half-price badge')}</FieldLabel>
            <Switch
              id={id}
              checked={values.enabled}
              onCheckedChange={(enabled) => form.setValue('enabled', enabled)}
            />
          </Field>
          <FieldDescription>
            {t(
              'Only saved prices are compared. This badge does not change charges.'
            )}
          </FieldDescription>
          {values.enabled && (
            <>
              <Field>
                <FieldLabel htmlFor={`${id}-reference`}>
                  {t('Comparison model')}
                </FieldLabel>
                <Combobox
                  id={`${id}-reference`}
                  className='w-full'
                  value={values.reference}
                  options={names.map((value) => ({ value, label: value }))}
                  placeholder={t('Select a model')}
                  onValueChange={(value) => {
                    form.setValue('reference', value ?? '')
                    form.setValue('groups', value ? candidates[value] : [])
                  }}
                />
                <FieldDescription>
                  {names.length
                    ? t(
                        'Only models with double the unit prices across all tiers are listed.'
                      )
                    : t('No model matches the half-price conditions.')}
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor={`${id}-groups`}>
                  {t('Show in groups')}
                </FieldLabel>
                <MultiSelect
                  id={`${id}-groups`}
                  options={groups.map((value) => ({ value, label: value }))}
                  selected={values.groups}
                  onChange={(list) => form.setValue('groups', list)}
                  placeholder={t('Select groups')}
                  maxVisibleChips={5}
                />
              </Field>
              <Field>
                <FieldLabel>{t('Ends at (local time, optional)')}</FieldLabel>
                <DateTimePicker
                  className='flex-wrap'
                  value={
                    values.expires_at
                      ? new Date(values.expires_at * 1000)
                      : undefined
                  }
                  onChange={(date) =>
                    form.setValue(
                      'expires_at',
                      date ? Math.floor(date.getTime() / 1000) : 0
                    )
                  }
                />
              </Field>
              {invalid && values.reference && (
                <p role='alert' className='text-destructive text-sm'>
                  {t('Check the comparison model, groups and end time.')}
                </p>
              )}
            </>
          )}
        </FieldGroup>
        <div className='flex justify-end gap-2'>
          <Button type='button' variant='outline' onClick={props.onClose}>
            {t('Cancel')}
          </Button>
          <Button type='submit' disabled={invalid || props.saving}>
            {t('Save')}
          </Button>
        </div>
      </FieldSet>
    </form>
  )
}
