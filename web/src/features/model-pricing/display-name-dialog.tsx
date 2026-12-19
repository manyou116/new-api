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
import { Type } from 'lucide-react'
import { useId, useState } from 'react'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { z } from 'zod'

import { Dialog } from '@/components/dialog'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { api } from '@/lib/api'
import { handleServerError } from '@/lib/handle-server-error'
import { requireServerSuccess } from '@/lib/server-error-message'

import { useCanEditModelPricing } from './api'

const endpoint = '/api/option/model_pricing/display_name'
const schema = z.object({
  display_name: z
    .string()
    .trim()
    .refine(
      (value) =>
        [...value].length <= 80 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)
    ),
})
type NameForm = z.infer<typeof schema>
type Names = NameForm & { automatic_name: string }

export function ModelDisplaySettings(props: { model: string }) {
  const { t } = useTranslation()
  const canEdit = useCanEditModelPricing()
  if (!canEdit) return null
  return (
    <div className='mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3'>
      <div className='text-sm font-medium'>{t('Model display')}</div>
      <DisplayNameDialog model={props.model} />
    </div>
  )
}

function DisplayNameDialog(props: { model: string }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const id = useId()
  const client = useQueryClient()
  const params = { model: props.model }
  const queryKey = ['model-display-name', props.model]
  const names = useQuery({
    queryKey,
    enabled: open,
    queryFn: async () => {
      const response = await api.get<{ success: boolean; data: Names }>(
        endpoint,
        { params }
      )
      return requireServerSuccess(response.data).data
    },
    refetchOnWindowFocus: false,
  })
  const save = useMutation({
    mutationFn: async (data: NameForm) => {
      const response = await api.put<{ success: boolean; data: Names }>(
        endpoint,
        data,
        { params }
      )
      return requireServerSuccess(response.data).data
    },
    onSuccess: (updated) => {
      client.setQueryData(queryKey, updated)
      void client.invalidateQueries({ queryKey: ['pricing'] })
      toast.success(t('Setting saved'))
      setOpen(false)
    },
    onError: (error) => handleServerError(error, t('Failed to update setting')),
  })
  const form = useForm<NameForm>({
    resolver: zodResolver(schema),
    values: { display_name: names.data?.display_name ?? '' },
  })
  const close = () => {
    if (save.isPending) return
    form.reset()
    setOpen(false)
  }
  return (
    <>
      <Button
        type='button'
        variant='outline'
        size='sm'
        onClick={() => setOpen(true)}
      >
        <Type data-icon='inline-start' />
        {t('Display name')}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) close()
        }}
        title={t('Model display name')}
        description={props.model}
        descriptionClassName='break-all font-mono'
        contentClassName='sm:max-w-md'
      >
        {names.isPending && <LoadingState />}
        {names.isError && (
          <ErrorState
            description={names.error.message}
            onRetry={() => void names.refetch()}
          />
        )}
        {names.isSuccess && (
          <form
            className='space-y-5'
            onSubmit={(event) => {
              event.stopPropagation()
              void form.handleSubmit((data) => save.mutate(data))(event)
            }}
          >
            <Field>
              <FieldLabel htmlFor={id}>{t('Display name')}</FieldLabel>
              <Input
                id={id}
                autoComplete='off'
                placeholder={names.data.automatic_name}
                disabled={save.isPending}
                aria-invalid={!!form.formState.errors.display_name}
                aria-describedby={`${id}-hint`}
                {...form.register('display_name')}
              />
              <FieldDescription id={`${id}-hint`}>
                {t(
                  'Leave blank for automatic formatting. API requests and copies use the original model ID.'
                )}
              </FieldDescription>
              {form.formState.errors.display_name && (
                <p className='text-destructive text-sm' role='alert'>
                  {t('Use up to 80 characters on one line.')}
                </p>
              )}
            </Field>
            <div className='bg-muted/50 rounded-lg border px-3 py-2.5'>
              <div className='text-muted-foreground text-xs'>
                {t('Preview')}
              </div>
              <div className='mt-1 text-base font-semibold tracking-tight [overflow-wrap:anywhere]'>
                {form.watch('display_name')?.trim() ||
                  names.data.automatic_name}
              </div>
            </div>
            <div className='flex justify-end gap-2'>
              <Button
                type='button'
                variant='outline'
                onClick={close}
                disabled={save.isPending}
              >
                {t('Cancel')}
              </Button>
              <Button
                type='submit'
                disabled={save.isPending || !form.formState.isDirty}
              >
                {t('Save')}
              </Button>
            </div>
          </form>
        )}
      </Dialog>
    </>
  )
}
