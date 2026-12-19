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
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'
import { useAuthStore } from '@/stores/auth-store'

import { HalfPriceDialog } from '../half-price-dialog'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  useAuthStore.getState().auth.setUser(null)
})

function renderEditor(role: number) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  useAuthStore.getState().auth.setUser({ id: 1, username: 'editor', role })
  render(
    <QueryClientProvider client={client}>
      <HalfPriceDialog model='astra' />
    </QueryClientProvider>
  )
  return userEvent.setup()
}

it('limits the promotion editor to pricing administrators', () => {
  renderEditor(10)
  expect(
    screen.queryByRole('button', { name: 'Configure half price' })
  ).not.toBeInTheDocument()
})

it('saves only the selected reference and eligible groups, independently of the pricing draft', async () => {
  const user = renderEditor(100)
  vi.spyOn(api, 'get').mockResolvedValue({
    data: {
      success: true,
      data: {
        rule: { enabled: false, reference: '', groups: null, expires_at: 0 },
        candidates: { 'astra-prev': ['default', 'pro'] },
      },
    },
  })
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  await user.click(screen.getByRole('button', { name: 'Configure half price' }))
  await user.click(
    await screen.findByRole('switch', { name: 'Show half-price badge' })
  )
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  await user.click(screen.getByRole('combobox', { name: 'Comparison model' }))
  await user.click(await screen.findByRole('option', { name: 'astra-prev' }))
  expect(screen.getByText('default')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() =>
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  )
  expect(put).toHaveBeenCalledWith(
    '/api/option/model_pricing/half_price',
    {
      enabled: true,
      reference: 'astra-prev',
      groups: ['default', 'pro'],
      expires_at: 0,
    },
    { params: { model: 'astra' } }
  )
})

it('allows disabling an expired promotion after its comparison price disappears', async () => {
  const user = renderEditor(100)
  vi.spyOn(api, 'get').mockResolvedValue({
    data: {
      success: true,
      data: {
        rule: {
          enabled: true,
          reference: 'retired',
          groups: ['default'],
          expires_at: 1,
        },
        candidates: {},
      },
    },
  })
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  await user.click(screen.getByRole('button', { name: 'Configure half price' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Check the comparison model'
  )
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  await user.click(
    screen.getByRole('switch', { name: 'Show half-price badge' })
  )
  await user.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() =>
    expect(put).toHaveBeenCalledWith(
      '/api/option/model_pricing/half_price',
      expect.objectContaining({ enabled: false }),
      { params: { model: 'astra' } }
    )
  )
})

it('previews a custom label, saves it separately and restores the automatic name when cleared', async () => {
  const user = renderEditor(100)
  const names = { display_name: '', automatic_name: 'GPT-6.3 Astra' }
  vi.spyOn(api, 'get').mockImplementation(async () => ({
    data: { success: true, data: { ...names } },
  }))
  const put = vi.spyOn(api, 'put').mockImplementation(async (_url, body) => {
    names.display_name = (body as { display_name: string }).display_name
    return { data: { success: true, data: { ...names } } }
  })
  const open = async () => {
    await user.click(screen.getByRole('button', { name: 'Display name' }))
    return screen.findByRole('textbox', { name: 'Display name' })
  }
  const input = await open()
  expect(input).toHaveAttribute('placeholder', 'GPT-6.3 Astra')
  await user.type(input, '  Astra Plus  ')
  expect(screen.getByText('Astra Plus')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() =>
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  )
  expect(put).toHaveBeenCalledWith(
    '/api/option/model_pricing/display_name',
    { display_name: 'Astra Plus' },
    { params: { model: 'astra' } }
  )
  const saved = await open()
  expect(saved).toHaveValue('Astra Plus')
  await user.clear(saved)
  expect(screen.getByText('GPT-6.3 Astra')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() =>
    expect(put).toHaveBeenLastCalledWith(
      '/api/option/model_pricing/display_name',
      { display_name: '' },
      { params: { model: 'astra' } }
    )
  )
})
