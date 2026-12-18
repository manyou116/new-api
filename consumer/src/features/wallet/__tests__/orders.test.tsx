import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { afterEach, expect, it, vi } from 'vitest'
import { clearAuth } from '@/lib/auth-state'
import OrdersPage from '../OrdersPage'

vi.mock('@/lib/session', () => ({ useSession: () => ({ user: { id: 61 } }) }))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function setup(fetcher: (path: string) => Promise<Response>) {
  clearAuth()
  vi.stubGlobal('fetch', fetcher)
  const i18n = createInstance()
  await i18n.init({ lng: 'en', resources: { en: { translation: {} } } })
  const router = createRouter({
    routeTree: createRootRoute({ component: OrdersPage }),
    history: createMemoryHistory(),
  })
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  )
}

it('requests the chosen order page and resets to the first page when page size or search changes', async () => {
  const fetcher = vi.fn(async (_path: string) =>
    Response.json({ success: true, data: { items: [], total: 65 } }),
  )
  await setup(fetcher)
  const user = userEvent.setup()
  await user.type(
    await screen.findByRole('spinbutton', { name: 'Go to page' }),
    '{Control>}a{/Control}3{Enter}',
  )
  await waitFor(() =>
    expect(fetcher).toHaveBeenCalledWith(
      expect.stringContaining('/api/user/topup/self?p=3&page_size=15&status=success&keyword='),
      expect.anything(),
    ),
  )
  await user.click(screen.getByRole('combobox', { name: 'Rows per page' }))
  await user.click(await screen.findByRole('option', { name: '30' }))
  await waitFor(() =>
    expect(fetcher).toHaveBeenCalledWith(
      expect.stringContaining('/api/user/topup/self?p=1&page_size=30&status=success&keyword='),
      expect.anything(),
    ),
  )
  await user.click(await screen.findByRole('button', { name: 'Page 2' }))
  await user.type(screen.getByRole('searchbox', { name: 'Search orders' }), 'abc&123')
  await user.click(screen.getByRole('button', { name: 'Search' }))
  await waitFor(() =>
    expect(fetcher).toHaveBeenCalledWith(
      expect.stringContaining(
        '/api/user/topup/self?p=1&page_size=30&status=success&keyword=abc%26123',
      ),
      expect.anything(),
    ),
  )
})

it('filters by local calendar days, resets pagination and keeps the applied search', async () => {
  vi.setSystemTime(new Date(2026, 10, 20, 15))
  const fetcher = vi.fn(async (_path: string) =>
    Response.json({ success: true, data: { items: [], total: 65 } }),
  )
  await setup(fetcher)
  const user = userEvent.setup()
  expect(await screen.findByRole('button', { name: 'Last 30 days' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await user.type(screen.getByRole('searchbox', { name: 'Search orders' }), 'FP-')
  await user.click(screen.getByRole('button', { name: 'Search' }))
  await user.click(await screen.findByRole('button', { name: 'Page 2' }))
  await user.click(screen.getByRole('button', { name: 'Last 7 days' }))
  await waitFor(() => {
    const params = new URL(fetcher.mock.lastCall![0], 'https://example.com').searchParams
    expect(params.get('p')).toBe('1')
    expect(params.get('keyword')).toBe('FP-')
    expect(params.get('start_timestamp')).toBe(String(+new Date(2026, 10, 14) / 1000))
    expect(params.get('end_timestamp')).toBe(String(+new Date(2026, 10, 21) / 1000))
  })
  await user.click(screen.getByRole('button', { name: 'This month' }))
  await waitFor(() => {
    const params = new URL(fetcher.mock.lastCall![0], 'https://example.com').searchParams
    expect(params.get('start_timestamp')).toBe(String(+new Date(2026, 10, 1) / 1000))
  })
})

it('applies a valid historical custom range, including its last day', async () => {
  vi.setSystemTime(new Date(2026, 10, 20, 15))
  const fetcher = vi.fn(async (_path: string) =>
    Response.json({ success: true, data: { items: [], total: 0 } }),
  )
  await setup(fetcher)
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Custom' }))
  const dialog = within(await screen.findByRole('dialog'))
  fireEvent.change(dialog.getByLabelText('From'), { target: { value: '2026-09-30' } })
  fireEvent.change(dialog.getByLabelText('Until'), { target: { value: '2026-09-01' } })
  await user.click(dialog.getByRole('button', { name: 'Apply filters' }))
  expect(dialog.getByRole('alert')).toBeVisible()
  expect(fetcher).toHaveBeenCalledTimes(1)
  fireEvent.change(dialog.getByLabelText('From'), { target: { value: '2026-09-01' } })
  fireEvent.change(dialog.getByLabelText('Until'), { target: { value: '2026-09-30' } })
  await user.click(dialog.getByRole('button', { name: 'Apply filters' }))
  await waitFor(() => {
    const params = new URL(fetcher.mock.lastCall![0], 'https://example.com').searchParams
    expect(params.get('start_timestamp')).toBe(String(+new Date(2026, 8, 1) / 1000))
    expect(params.get('end_timestamp')).toBe(String(+new Date(2026, 9, 1) / 1000))
  })
  expect(screen.getByRole('button', { name: 'Custom' })).toHaveAttribute('aria-pressed', 'true')
})

it('selects calendar days across months and discards unapplied edits', async () => {
  vi.setSystemTime(new Date(2026, 10, 20, 15))
  const fetcher = vi.fn(async (_path: string) =>
    Response.json({ success: true, data: { items: [], total: 0 } }),
  )
  await setup(fetcher)
  const user = userEvent.setup()
  const custom = await screen.findByRole('button', { name: 'Custom' })
  await user.click(custom)
  const dialog = within(await screen.findByRole('dialog'))
  expect(dialog.getByRole('button', { name: /November 21st, 2026/ })).toBeDisabled()
  await user.click(dialog.getByRole('button', { name: /November 2nd, 2026/ }))
  expect(dialog.getByLabelText('Until')).toHaveValue('')
  await user.click(dialog.getByRole('button', { name: 'Previous month' }))
  await user.click(dialog.getByRole('button', { name: /October 30th, 2026/ }))
  expect(dialog.getByLabelText('From')).toHaveValue('2026-10-30')
  expect(dialog.getByLabelText('Until')).toHaveValue('2026-11-02')
  expect(fetcher).toHaveBeenCalledTimes(1)
  await user.click(dialog.getByRole('button', { name: 'Apply filters' }))
  await waitFor(() => {
    const params = new URL(fetcher.mock.lastCall![0], 'https://example.com').searchParams
    expect(params.get('start_timestamp')).toBe(String(+new Date(2026, 9, 30) / 1000))
    expect(params.get('end_timestamp')).toBe(String(+new Date(2026, 10, 3) / 1000))
  })
  await user.click(custom)
  await user.click(screen.getByRole('button', { name: /November 8th, 2026/ }))
  await user.keyboard('{Escape}')
  await waitFor(() => expect(custom).toHaveFocus())
  await user.click(custom)
  expect(screen.getByLabelText('From')).toHaveValue('2026-10-30')
  expect(screen.getByLabelText('Until')).toHaveValue('2026-11-02')
  await user.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(fetcher).toHaveBeenCalledTimes(2)
})

it('rejects impossible, future and oversized manual ranges and supports a one-day selection', async () => {
  vi.setSystemTime(new Date(2026, 10, 20, 15))
  const fetcher = vi.fn(async (_path: string) =>
    Response.json({ success: true, data: { items: [], total: 0 } }),
  )
  await setup(fetcher)
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Custom' }))
  const dialog = within(await screen.findByRole('dialog'))
  const apply = dialog.getByRole('button', { name: 'Apply filters' })
  for (const [from, until] of [
    ['2026-02-31', '2026-03-05'],
    ['2025-10-01', '2026-11-02'],
    ['2026-11-01', '2026-11-21'],
  ]) {
    fireEvent.change(dialog.getByLabelText('From'), { target: { value: from } })
    fireEvent.change(dialog.getByLabelText('Until'), { target: { value: until } })
    await user.click(apply)
    expect(dialog.getByRole('alert')).toBeVisible()
    expect(fetcher).toHaveBeenCalledTimes(1)
  }
  // A phone keypad can enter eight digits without hyphens.
  fireEvent.change(dialog.getByLabelText('Until'), { target: { value: '20261112' } })
  expect(dialog.getByLabelText('Until')).toHaveValue('2026-11-12')
  const day = dialog.getByRole('button', { name: /November 9th, 2026/ })
  await user.click(day)
  await user.click(day)
  expect(dialog.getByLabelText('From')).toHaveValue('2026-11-09')
  expect(dialog.getByLabelText('Until')).toHaveValue('2026-11-09')
  await user.click(apply)
  await waitFor(() => {
    const params = new URL(fetcher.mock.lastCall![0], 'https://example.com').searchParams
    expect(params.get('start_timestamp')).toBe(String(+new Date(2026, 10, 9) / 1000))
    expect(params.get('end_timestamp')).toBe(String(+new Date(2026, 10, 10) / 1000))
  })
})

it('retains visible orders during page loading and removes them when the search changes', async () => {
  let resolvePage!: (value: Response) => void
  const deferredPage = new Promise<Response>((resolve) => {
    resolvePage = resolve
  })
  let resolveSearch!: (value: Response) => void
  const deferredSearch = new Promise<Response>((resolve) => {
    resolveSearch = resolve
  })
  const order = {
    id: 1,
    trade_no: 'fixture-order-one',
    create_time: 1790000000,
    payment_method: 'alipay',
    money: 10,
    status: 'success',
  }
  await setup(async (path) => {
    if (path.includes('keyword=missing')) return deferredSearch
    if (path.includes('p=2')) return deferredPage
    return Response.json({ success: true, data: { items: [order], total: 20 } })
  })
  const user = userEvent.setup()
  await screen.findByText('fixture-order-one')
  const table = screen.getByRole('table')
  const loadingStatus = screen.getByTestId('orders-page-status')
  expect(loadingStatus).toHaveTextContent('')
  await user.click(screen.getByRole('button', { name: 'Next page' }))
  expect(screen.getByRole('table')).toBe(table)
  expect(screen.getByText('fixture-order-one')).toBeVisible()
  expect(screen.getByTestId('orders-page-status')).toBe(loadingStatus)
  expect(loadingStatus).toHaveTextContent('Loading…')
  await act(async () =>
    resolvePage(
      Response.json({
        success: true,
        data: { items: [{ ...order, id: 2, trade_no: 'fixture-order-two' }], total: 20 },
      }),
    ),
  )
  await screen.findByText('fixture-order-two')
  expect(screen.getByTestId('orders-page-status')).toBe(loadingStatus)
  expect(loadingStatus).toHaveTextContent('')
  await user.type(screen.getByRole('searchbox', { name: 'Search orders' }), 'missing')
  await user.click(screen.getByRole('button', { name: 'Search' }))
  expect(screen.queryByText('fixture-order-two')).not.toBeInTheDocument()
  await act(async () =>
    resolveSearch(Response.json({ success: true, data: { items: [], total: 0 } })),
  )
})

it('shows only completed payments from the server and explains an empty payment history', async () => {
  const completed = {
    id: 2,
    trade_no: 'completed-order',
    create_time: 1790000000,
    payment_method: 'alipay',
    money: 10,
    status: 'success',
  }
  const pending = { ...completed, id: 3, trade_no: 'pending-order', status: 'pending' }
  const fetcher = vi.fn(async (path: string) => {
    const params = new URL(path, 'https://example.com').searchParams
    if (params.get('keyword') === 'missing') {
      return Response.json({ success: true, data: { items: [], total: 0 } })
    }
    const items = params.get('status') === 'success' ? [completed] : [pending, completed]
    return Response.json({ success: true, data: { items, total: items.length } })
  })
  await setup(fetcher)
  expect(await screen.findByText('completed-order')).toBeVisible()
  expect(screen.queryByText('pending-order')).not.toBeInTheDocument()
  expect(screen.getByText('Only completed payments are shown.')).toBeVisible()
  expect(screen.getByText('1–1 of 1')).toBeVisible()
  const user = userEvent.setup()
  expect(screen.getByText('Alipay')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Copy order number' }))
  expect(await navigator.clipboard.readText()).toBe('completed-order')
  expect(screen.getByRole('button', { name: 'Copied' })).toBeVisible()
  const search = screen.getByRole('searchbox', { name: 'Search orders' })
  await user.type(search, 'missing')
  await user.click(screen.getByRole('button', { name: 'Search' }))
  expect(await screen.findByText('No matching payments')).toBeVisible()
  expect(screen.queryByText('completed-order')).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Clear search' }))
  expect(await screen.findByText('completed-order')).toBeVisible()
  expect(search).toHaveFocus()
  expect(search).toHaveValue('')
})

it('keeps the range and search available without a pager when there are no orders', async () => {
  await setup(async () => Response.json({ success: true, data: { items: [], total: 0 } }))
  expect(await screen.findByText('No payment records yet')).toBeVisible()
  expect(screen.getByRole('searchbox', { name: 'Search orders' })).toBeVisible()
  expect(screen.getByRole('button', { name: 'Last 30 days' })).toBeEnabled()
  expect(screen.queryByRole('navigation', { name: 'Pagination' })).not.toBeInTheDocument()
})
