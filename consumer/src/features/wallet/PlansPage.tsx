import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  LoadingState,
  Modal,
  PageHeader,
  Select,
} from '@/components/ui'
import { toIntlLocale } from '@/i18n/languages'
import { CatalogProvider, useCatalog } from '@/lib/catalog'
import { ServiceGroupOptions } from '@/components/service-group-options'
import { PlanGroupLinks } from './PlanGroupLinks'
import { ModelPriceList } from '@/components/model-price-list'
import { request } from '@/lib/api'
import { formatDate, formatMoney, formatBalance } from '@/lib/format'
import { useSession } from '@/lib/session'
import { useStatus } from '@/lib/status'
import { CheckoutDialog } from './CheckoutDialog'
import { PaymentMethods } from './PaymentMethods'
import { ActivePlanSummary } from './ActivePlanSummary'
import { PlanCardFace } from './PlanCardFace'
import { getPlanAppearance } from './plan-appearance'
import {
  createCheckout,
  enabledMethods,
  getPlans,
  getPlanPricing,
  getSubscriptions,
  getTopupInfo,
  type Checkout,
  type SubscriptionPlan,
} from './api'
import './wallet.css'

export default function PlansPage() {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const cache = useQueryClient()
  const session = useSession()
  const site = useStatus()
  const plans = useQuery({ queryKey: ['plans'], queryFn: getPlans })
  const subscriptions = useQuery({ queryKey: ['subscriptions'], queryFn: getSubscriptions })
  const info = useQuery({ queryKey: ['topup-info'], queryFn: getTopupInfo })
  const activeIDs = new Set(
    subscriptions.data?.subscriptions.map(({ subscription }) => subscription.id),
  )
  const history =
    subscriptions.data?.all_subscriptions.filter(
      ({ subscription }) => !activeIDs.has(subscription.id),
    ) || []
  const [preview, setPreview] = useState<{ plan: SubscriptionPlan; group: string } | null>(null)
  const [selected, setSelected] = useState<SubscriptionPlan | null>(null)
  const [method, setMethod] = useState('')
  const [checkout, setCheckout] = useState<Checkout | null>(null)
  const [notice, setNotice] = useState('')
  const refresh = async () => {
    await Promise.all([
      session.refreshUser(),
      cache.invalidateQueries({ queryKey: ['subscriptions'] }),
      cache.invalidateQueries({ queryKey: ['topup-orders'] }),
    ])
    setCheckout(null)
  }
  const preference = useMutation({
    mutationFn: (billing_preference: string) =>
      request('/api/subscription/self/preference', {
        method: 'PUT',
        body: JSON.stringify({ billing_preference }),
      }),
    onSuccess: () => cache.invalidateQueries({ queryKey: ['subscriptions'] }),
  })
  const paymentMethods =
    selected && info.data
      ? enabledMethods(info.data).filter((item) => {
          if (item.type === 'stripe') return !!selected.stripe_price_id
          if (item.type === 'waffo_pancake') return !!selected.waffo_pancake_product_id
          return item.type !== 'waffo' && item.type !== 'creem'
        })
      : []
  if (selected?.creem_product_id && info.data?.enable_creem_topup)
    paymentMethods.push({ type: 'creem', name: 'Creem' })
  if (selected?.allow_balance_pay !== false && selected)
    paymentMethods.unshift({ type: 'balance', name: t('Wallet balance') })
  const activeMethod = paymentMethods.some((item) => item.type === method)
    ? method
    : paymentMethods[0]?.type || ''
  const buy = useMutation({
    mutationFn: async () => {
      if (!selected || !activeMethod) throw new Error('Choose a payment method.')
      if (activeMethod === 'balance') {
        await request('/api/subscription/balance/pay', {
          method: 'POST',
          body: JSON.stringify({ plan_id: selected.id }),
        })
        setSelected(null)
        // The purchase already succeeded. A failed follow-up read must not
        // leave a purchase confirmation open and invite a second debit.
        setNotice('Your plan was purchased. Refresh your balance to see the latest amount.')
        try {
          await refresh()
          setNotice('Your plan is active. Your balance has been updated.')
        } catch {
          /* The purchase receipt remains authoritative; refreshing is safe to retry. */
        }
        return
      }
      let provider = 'epay'
      if (['stripe', 'creem'].includes(activeMethod)) provider = activeMethod
      if (activeMethod === 'waffo_pancake') provider = 'waffo-pancake'
      const result = await createCheckout(`/api/subscription/${provider}/pay`, {
        plan_id: selected.id,
        payment_method: activeMethod,
      })
      setSelected(null)
      setCheckout(result)
    },
  })
  return (
    <div className="page-stack page-compact plans-page">
      <PageHeader
        compact
        title={t('My cards')}
        description={t('A little card. More room to create.')}
        actions={
          subscriptions.data && (
            <div className="plans-preference">
              <Field
                label={t('Billing preference')}
                hint={t('The server applies your plan restrictions and available balance.')}
              >
                <Select
                  value={subscriptions.data.billing_preference}
                  disabled={preference.isPending}
                  onValueChange={(value) => preference.mutate(value)}
                  options={[
                    { value: 'subscription_first', label: t('Use plan first, then wallet') },
                    { value: 'wallet_first', label: t('Use wallet first, then plan') },
                    { value: 'subscription_only', label: t('Use plan only') },
                    { value: 'wallet_only', label: t('Use wallet only') },
                  ]}
                />
              </Field>
            </div>
          )
        }
      />
      {notice && <p role="status">{t(notice)}</p>}
      <ActivePlanSummary />
      {preference.error && <ErrorState error={preference.error} />}
      <h2>{t('Find your next card')}</h2>
      {plans.isPending && <LoadingState />}
      {plans.error && <ErrorState error={plans.error} retry={() => void plans.refetch()} />}
      {!plans.error && plans.data?.length === 0 && (
        <EmptyState
          illustration
          title={t('No plans available yet')}
          description={t('You can continue using your wallet balance.')}
        />
      )}
      <div className="card-grid plans-catalog" data-card-gallery="true">
        {plans.data?.map(({ plan }) => (
          <Card
            key={plan.id}
            className="plan-card"
            data-plan-appearance={getPlanAppearance(plan.id, plan.card_theme)}
          >
            <PlanCardFace plan={plan} />
            <div className="card-purchase-info">
              <ul className="plan-details">
                <li>
                  <Check size={13} aria-hidden="true" />
                  <span>
                    {t('Allowance reset')}: {t(plan.quota_reset_period)}
                  </span>
                </li>
                <li>
                  <Check size={13} aria-hidden="true" />
                  <span>
                    {t('Service groups')}:{' '}
                    <PlanGroupLinks
                      value={plan.allowed_token_groups}
                      onSelect={(group) => setPreview({ plan, group })}
                    />
                  </span>
                </li>
                <li>
                  <Check size={13} aria-hidden="true" />
                  <span>
                    {t(
                      plan.allow_wallet_overflow
                        ? 'Wallet pays when allowance runs out'
                        : 'Requests stop when allowance runs out',
                    )}
                  </span>
                </li>
                {plan.upgrade_group && (
                  <li>
                    <Check size={13} aria-hidden="true" />
                    <span>
                      {t('Account group after purchase')}: {plan.upgrade_group}
                    </span>
                  </li>
                )}
              </ul>
              <div className="card-purchase-footer">
                <div className="plan-purchase-price">
                  <span className="muted card-price-label">{t('Card price')}</span>
                  <strong className="plan-price">
                    {formatMoney(plan.price_amount, plan.currency || 'USD', locale)}
                  </strong>
                </div>
                <Button
                  className="card-buy-button"
                  onClick={() => {
                    setSelected(plan)
                    setMethod('')
                    buy.reset()
                  }}
                >
                  {t('Buy')}
                </Button>
              </div>
            </div>
          </Card>
        ))}
      </div>

      {!!history.length && (
        <details className="stack">
          <summary>{t('Past cards')}</summary>
          {history.map(({ subscription, card_theme }) => (
            <Card
              key={subscription.id}
              className="plan-history-item"
              data-plan-appearance={getPlanAppearance(subscription.plan_id, card_theme)}
            >
              <div className="row">
                <strong className="plan-history-title">
                  {getPlanAppearance(subscription.plan_id, card_theme) && (
                    <span className="plan-card-mark" aria-hidden="true" />
                  )}
                  {plans.data?.find(({ plan }) => plan.id === subscription.plan_id)?.plan.title ||
                    t('Plan #{{id}}', { id: subscription.plan_id })}
                </strong>
                <Badge>{t(subscription.status)}</Badge>
              </div>
              <p className="muted">
                {formatDate(subscription.start_time, locale)} —{' '}
                {formatDate(subscription.end_time, locale)}
              </p>
              <p>
                {t('Remaining allowance')}:{' '}
                {subscription.amount_total === 0
                  ? t('Unlimited allowance')
                  : formatBalance(
                      Math.max(0, subscription.amount_total - subscription.amount_used),
                      site.data,
                      locale,
                    )}
              </p>
              {subscription.next_reset_time > 0 && (
                <p className="muted">
                  {t('Next reset')}: {formatDate(subscription.next_reset_time, locale)}
                </p>
              )}
            </Card>
          ))}
        </details>
      )}
      <Modal
        open={!!selected}
        onClose={() => {
          if (!buy.isPending) setSelected(null)
        }}
        title={t('Confirm your card')}
        description={
          selected
            ? `${selected.title} · ${formatMoney(selected.price_amount, selected.currency || 'USD', locale)}`
            : undefined
        }
      >
        <div className="stack">
          {info.isPending && <LoadingState />}
          {info.error && <ErrorState error={info.error} retry={() => void info.refetch()} />}
          <PaymentMethods
            label={t('Payment method')}
            methods={paymentMethods}
            value={activeMethod}
            onChange={setMethod}
            disabled={buy.isPending}
          />
          {activeMethod === 'balance' && (
            <p className="muted">
              {t('The plan price will be deducted from your wallet immediately.')}
            </p>
          )}
          {buy.error && <ErrorState error={buy.error} />}
          <Button
            busy={buy.isPending}
            disabled={!activeMethod || info.isPending}
            onClick={() => buy.mutate()}
          >
            {t('Confirm purchase')}
          </Button>
        </div>
      </Modal>
      <Modal
        open={!!preview}
        onClose={() => setPreview(null)}
        title={t('Plan model preview')}
        description={
          preview ? [preview.plan.title, preview.group].filter(Boolean).join(' · ') : undefined
        }
        className="model-prices-modal"
      >
        {preview &&
          (preview.group ? (
            <PlanGroupModels
              key={`${preview.plan.id}:${preview.group}`}
              planId={preview.plan.id}
              group={preview.group}
            />
          ) : (
            <CatalogProvider scope="plan-preview-groups">
              <AvailablePlanGroups planId={preview.plan.id} />
            </CatalogProvider>
          ))}
      </Modal>
      <CheckoutDialog
        checkout={checkout}
        onClose={() => setCheckout(null)}
        onRefresh={() => {
          void refresh().catch(() => setNotice('Could not refresh your balance. Please try again.'))
        }}
      />
    </div>
  )
}

function PlanGroupModels(props: { planId: number; group: string }) {
  const { t } = useTranslation()
  const session = useSession()
  const preview = useQuery({
    queryKey: [
      'plan-pricing',
      session.user?.id,
      session.sessionId,
      session.user?.group,
      props.planId,
      props.group,
    ],
    queryFn: () => getPlanPricing(props.planId, props.group),
    enabled: session.status === 'authenticated',
  })
  if (preview.isPending) return <LoadingState />
  if (preview.error)
    return <ErrorState error={preview.error} retry={() => void preview.refetch()} />
  const data = preview.data
  if (!data.models.length)
    return <EmptyState title={t('No models are configured for this plan group yet.')} />
  return (
    <div className="stack">
      <p className="muted">
        {t(
          'Prices use current rules for account group {{group}} after purchase. Final charges follow the rules in effect when used.',
          { group: data.purchase_user_group },
        )}
      </p>
      {!data.selectable_after_purchase && (
        <p role="status" className="muted">
          {t(
            'This plan covers spending in this group but does not grant access. Contact the administrator before purchasing.',
          )}
        </p>
      )}
      {!data.selectable_now && data.selectable_after_purchase && (
        <p className="muted">{t('Available after purchasing this plan.')}</p>
      )}
      <ModelPriceList models={data.models} group={data.group} planId={props.planId} />
    </div>
  )
}

function AvailablePlanGroups(props: { planId: number }) {
  const { t } = useTranslation()
  const catalog = useCatalog()
  const groups = catalog.groups.filter((group) => group.id !== 'auto')
  const selected = groups.find((group) => group.id === catalog.group)?.id || groups[0]?.id || ''
  if (catalog.metadataPending) return <LoadingState />
  if (catalog.metadataError)
    return <ErrorState error={catalog.metadataError} retry={catalog.refetch} />
  if (!selected)
    return (
      <EmptyState
        compact
        title={t(
          'This service group is not available to your account. Contact the administrator to check access.',
        )}
      />
    )
  return (
    <div className="stack">
      <ServiceGroupOptions
        label={t('Service groups')}
        groups={groups}
        value={selected}
        onValueChange={catalog.setGroup}
        status={t(
          'Group choices reflect your current account. Plan access after purchase may differ.',
        )}
      />
      <PlanGroupModels key={`${props.planId}:${selected}`} planId={props.planId} group={selected} />
    </div>
  )
}
