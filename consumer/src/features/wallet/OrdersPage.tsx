import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { ArrowUpRight, CalendarRange, Info, RefreshCw, SearchX } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  CopyButton,
  SearchField,
  LoadingState,
  PageHeader,
} from '@/components/ui'
import { request } from '@/lib/api'
import { toIntlLocale } from '@/i18n/languages'
import { useSession } from '@/lib/session'
import { Pagination } from '@/components/pagination'
import { formatDate, formatNumber } from '@/lib/format'
import './wallet.css'
import { PaymentBrand } from './PaymentMethods'
import { PaymentReturnStatus } from './PaymentReturnStatus'
import { OrderDateFilter, orderDateBounds, orderDatePreset } from './OrderDateFilter'

interface TopupOrder {
  id: number
  amount: number
  money: number
  trade_no: string
  payment_method: string
  create_time: number
  status: string
}
interface OrderPage {
  items: TopupOrder[]
  total: number
}
export default function OrdersPage() {
  const { t, i18n } = useTranslation()
  const { user } = useSession()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(15)
  const [search, setSearch] = useState('')
  const [keyword, setKeyword] = useState('')
  const paymentNames = new Map([
    ['alipay', t('Alipay')],
    ['wxpay', t('WeChat Pay')],
    ['balance', t('Wallet balance')],
    ['stripe', 'Stripe'],
    ['creem', 'Creem'],
    ['waffo', 'Waffo'],
    ['waffo_pancake', 'Waffo Pancake'],
  ])
  const [dates, setDates] = useState(() => orderDatePreset('last30'))
  const { start, end } = orderDateBounds(dates)
  const rangeParams = `start_timestamp=${start}&end_timestamp=${end}`
  const orders = useQuery<OrderPage>({
    queryKey: ['topup-orders', user?.id, keyword, page, pageSize, rangeParams],
    placeholderData: (previous, query) =>
      query?.queryKey[1] === user?.id &&
      query?.queryKey[2] === keyword &&
      query?.queryKey[5] === rangeParams
        ? previous
        : undefined,
    queryFn: ({ signal }) =>
      request<OrderPage>(
        `/api/user/topup/self?p=${page}&page_size=${pageSize}&status=success&keyword=${encodeURIComponent(keyword)}&${rangeParams}`,
        { signal },
      ),
  })
  function updateSearch(value: string) {
    setSearch(value)
    if (!value && keyword) {
      setKeyword('')
      setPage(1)
    }
  }
  return (
    <div className="page-stack page-compact orders-page">
      <PaymentReturnStatus />
      <PageHeader
        compact
        title={t('Payment records')}
        description={
          <span className="order-caption">
            <span>{t('Only completed payments are shown.')}</span>
            <span className="order-filter-dates" aria-live="polite">
              <CalendarRange size={15} aria-hidden />
              {new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).formatRange(
                new Date(start * 1000),
                new Date(end * 1000 - 1),
              )}
            </span>
          </span>
        }
        actions={
          <Button
            variant="secondary"
            aria-label={t('Refresh')}
            showTooltip
            onClick={() => void orders.refetch()}
            busy={orders.isFetching}
          >
            <RefreshCw size={16} aria-hidden />
            <span className="order-refresh-label">{t('Refresh')}</span>
          </Button>
        }
      />
      <div className="order-filter-bar">
        <OrderDateFilter
          value={dates}
          onChange={(next) => {
            setDates(next)
            setPage(1)
          }}
        />
        <form
          className="order-filter-search"
          onSubmit={(event) => {
            event.preventDefault()
            setKeyword(search)
            setPage(1)
          }}
        >
          <SearchField
            label={t('Search orders')}
            placeholder={t('Search by order number')}
            value={search}
            onValueChange={updateSearch}
          />
          <Button variant={search ? 'primary' : 'ghost'} type="submit">
            {t('Search')}
          </Button>
        </form>
      </div>
      {orders.isPending && <LoadingState />}
      <div role="status" className="query-status" data-testid="orders-page-status">
        {orders.isPlaceholderData ? t('Loading…') : null}
      </div>
      {orders.error && <ErrorState error={orders.error} retry={() => void orders.refetch()} />}
      {!orders.error && orders.data?.items.length === 0 && (
        <EmptyState
          illustration={!keyword}
          icon={SearchX}
          action={
            keyword ? (
              <Button variant="secondary" onClick={() => updateSearch('')}>
                {t('Clear filters')}
              </Button>
            ) : (
              <Link to="/wallet" className="button button-secondary">
                {t('My wallet')}
              </Link>
            )
          }
          title={keyword ? t('No matching payments') : t('No payment records yet')}
          description={
            keyword
              ? t('Try another order number.')
              : t('Your completed payments will appear here.')
          }
        />
      )}
      {!!orders.data?.items.length && (
        <div className="consumer-table-wrap" aria-busy={orders.isPlaceholderData}>
          <table className="consumer-table">
            <thead>
              <tr>
                <th scope="col">{t('Order')}</th>
                <th scope="col">{t('Order date')}</th>
                <th scope="col">{t('Payment method')}</th>
                <th scope="col">{t('Payment amount')}</th>
                <th scope="col">{t('Status')}</th>
              </tr>
            </thead>
            <tbody>
              {orders.data.items.map((order) => (
                <tr key={order.id}>
                  <td data-label={t('Order')}>
                    <div className="order-number">
                      <code>{order.trade_no}</code>
                      {order.trade_no && (
                        <CopyButton
                          iconOnly
                          value={order.trade_no}
                          label={t('Copy order number')}
                        />
                      )}
                    </div>
                  </td>
                  <td data-label={t('Order date')}>{formatDate(order.create_time, locale)}</td>
                  <td data-label={t('Payment method')}>
                    <span className="order-payment">
                      <PaymentBrand method={order.payment_method} />
                      {paymentNames.get(order.payment_method) ?? order.payment_method}
                    </span>
                  </td>
                  <td data-label={t('Payment amount')}>
                    <strong>{formatNumber(order.money, locale)}</strong>
                  </td>
                  <td data-label={t('Status')}>
                    <Badge>{t(order.status)}</Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!!orders.data?.items.length && (
        <p className="muted">{t('Payment amounts use each provider’s checkout currency.')}</p>
      )}
      {orders.data && (orders.data.total > 0 || page > 1) && (
        <Pagination
          page={page}
          pageSize={pageSize}
          total={orders.data.total}
          onPageChange={setPage}
          onPageSizeChange={(size) => {
            setPageSize(size)
            setPage(1)
          }}
        />
      )}
      <p className="muted order-note">
        <Info size={15} aria-hidden />
        <span>
          {t(
            'This list shows payment records returned by the server, including wallet recharges and recorded plan payments. Check plan history for activated allowances.',
          )}{' '}
          <Link to="/plans" className="text-link">
            {t('View plans')} <ArrowUpRight size={13} aria-hidden />
          </Link>
        </span>
      </p>
    </div>
  )
}
