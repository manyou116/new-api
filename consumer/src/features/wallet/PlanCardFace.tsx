import { useTranslation } from 'react-i18next'
import { CardCircuit } from '@/components/card-circuit'
import { toIntlLocale } from '@/i18n/languages'
import { formatBalance } from '@/lib/format'
import { useStatus } from '@/lib/status'
import { useSiteBrand } from '@/lib/use-site-brand'
import type { SubscriptionPlan } from './api'
import './plan-appearance.css'

/** Decorative card face; all entitlement values remain live server data. */
export function PlanCardFace(props: { plan: SubscriptionPlan }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const site = useStatus()
  const brand = useSiteBrand()
  const duration =
    props.plan.duration_unit === 'custom'
      ? t('{{count}} seconds', { count: props.plan.custom_seconds })
      : t('{{count}} {{unit}}', {
          count: props.plan.duration_value,
          unit: t(props.plan.duration_unit),
        })
  return (
    <div className="membership-card">
      <CardCircuit />
      <div className="membership-card-top">
        <span>{brand.domain || brand.name}</span>
        <span>{t('Access card')}</span>
      </div>
      <div className="membership-card-title">
        <h3>{props.plan.title}</h3>
        {props.plan.subtitle && <p>{props.plan.subtitle}</p>}
      </div>
      <div className="membership-card-facts">
        <div>
          <span>
            {t(
              props.plan.quota_reset_period === 'never'
                ? 'Total allowance'
                : 'Total allowance this cycle',
            )}
          </span>
          <strong>
            {props.plan.total_amount === 0
              ? t('Unlimited allowance')
              : formatBalance(props.plan.total_amount, site.data, locale)}
          </strong>
        </div>
        <div>
          <span>{t('Plan validity')}</span>
          <strong>{duration}</strong>
        </div>
      </div>
    </div>
  )
}
