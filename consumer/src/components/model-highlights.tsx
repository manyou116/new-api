import { useEffect, useState, type ReactNode } from 'react'
import { Percent, ChevronDown } from 'lucide-react'
import { toIntlLocale } from '@/i18n/languages'
import type { PricingModel } from '@/lib/catalog'
import { formatMoney, formatNumber } from '@/lib/format'
import { useModelQuote, type HalfPrice, type ContextPrices } from './model-price'
import { useTranslation } from 'react-i18next'
import { Badge, Button, Select } from './ui'
import './model-highlights.css'

// Exact catalog tags are display metadata only. Prices always come from the quote.
const highlights = new Map([
  ['推荐', { kind: 'recommended', label: 'Recommended' }],
  ['新品', { kind: 'new', label: 'New' }],
])

export function modelTags(tags = '') {
  return new Set(
    tags
      .split(',')
      .map((tag) => tag.trim())
      .filter((tag) => tag && tag !== '半价'),
  )
}

export function ordinaryModelTags(tags?: string) {
  return [...modelTags(tags)].filter((tag) => !highlights.has(tag))
}

// Wake an already open page when the first visible offer expires. Long
// deadlines exceed the maximum delay supported by browser timers.
function useExpiry(deadline?: number) {
  const [, tick] = useState(0)
  useEffect(() => {
    if (!deadline) return
    let timer: number
    const schedule = () => {
      const delay = deadline * 1000 - Date.now()
      if (delay <= 0) tick((n) => n + 1)
      else timer = window.setTimeout(schedule, Math.min(delay, 2_147_483_647))
    }
    schedule()
    return () => window.clearTimeout(timer)
  }, [deadline])
  return deadline === 0 || (!!deadline && deadline * 1000 > Date.now())
}

export function useHalfPriceModels(models: PricingModel[], group: string) {
  const names = new Set<string>()
  let next = 0
  const now = Date.now()
  for (const model of models) {
    const offer = model.half_price
    if (!offer?.groups.includes(group) || group === 'auto') continue
    const end = offer.expires_at
    if (end !== 0 && !(end * 1000 > now)) continue
    if (end && (!next || end < next)) next = end
    names.add(model.model_name)
  }
  useExpiry(next)
  return names
}

export function useCurrentOffer(query: ReturnType<typeof useModelQuote>) {
  const deal = query.data?.half_price
  const live = useExpiry(deal?.expires_at)
  if (!live || query.error || !deal || !query.data || query.data.quotes.length !== 1) return
  const quote = query.data.quotes[0]
  const info = quote.billing_explanation
  if (
    quote.billing_unit !== 'token' ||
    quote.unavailable_reason ||
    info?.status !== 'available' ||
    !info.unit_prices ||
    !deal.reference ||
    !deal.rates?.within ||
    (info.context_rates?.threshold ?? 0) !== deal.rates.threshold
  )
    return
  if (
    deal.rates.threshold &&
    (!info.context_rates?.above || !info.context_rates.within || !deal.rates.above)
  )
    return
  return deal
}

function HalfPriceBadge(props: { model: string; group: string; planId?: number }) {
  const { t } = useTranslation()
  // Reuse the summary's query, including the plan and the account's actual group.
  const offer = useCurrentOffer(
    useModelQuote(props.model, props.group, undefined, true, props.planId),
  )
  if (!offer) return null
  return (
    <Badge data-highlight="sale">
      <Percent size={12} aria-hidden />
      {t('Half price')}
    </Badge>
  )
}

export function ModelHighlights(props: {
  tags?: string
  model: string
  group: string
  planId?: number
  promoted: boolean
}) {
  const { t } = useTranslation()
  const tags = modelTags(props.tags)
  const items = [...highlights].filter(([tag]) => tags.has(tag))
  if (!items.length && !props.promoted) return null
  return (
    <span className="row model-highlights">
      {props.promoted && (
        <HalfPriceBadge model={props.model} group={props.group} planId={props.planId} />
      )}
      {items.map(([tag, item]) => (
        <Badge key={tag} data-highlight={item.kind}>
          {t(item.label)}
        </Badge>
      ))}
    </span>
  )
}

export function HalfPriceSummary(props: {
  offer: HalfPrice
  rates: Record<string, number>
  context?: ContextPrices
  example: ReactNode
  sampleInput: number
  columns: readonly { key: string; label: string }[]
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [expanded, setExpanded] = useState(false)
  const [tier, setTier] = useState('within')
  const context = props.context
  const reference = props.offer.rates
  const threshold = context?.threshold
  const above = !!threshold && tier === 'above'
  const showExample =
    !threshold || (above ? props.sampleInput > threshold : props.sampleInput <= threshold)
  const values = (above ? context?.above : context?.within) ?? props.rates
  const peer = above ? reference.above : reference.within
  const name = props.offer.reference_display_name || props.offer.reference
  const version = name.match(/^GPT-([0-9.]+) Astra$/)?.[1]
  return (
    <div className="model-price-summary sale-summary">
      <div className="sale-context">
        <span>{t('USD per million tokens')}</span>
        {!!threshold && (
          <div className="sale-tier">
            <span>{t('Input context')}</span>
            <Select
              aria-label={t('Input context')}
              value={tier}
              onValueChange={setTier}
              options={[
                { value: 'within', label: '≤ ' + formatNumber(threshold, locale) },
                { value: 'above', label: '> ' + formatNumber(threshold, locale) },
              ]}
            />
          </div>
        )}
      </div>
      <dl className="price-comparison-values" aria-live="polite">
        {props.columns.map(({ key, label }) => {
          const current = values[key]
          const other = peer?.[key]
          return (
            <div key={key}>
              <dt>{t(label)}</dt>
              <dd>
                {typeof current === 'number' && Number.isFinite(current)
                  ? formatMoney(current, 'USD', locale)
                  : '—'}
                {expanded && typeof other === 'number' && (
                  <small>
                    <span className="sr-only">{name} </span>
                    {version && <span aria-hidden>{version} </span>}
                    {formatMoney(other, 'USD', locale)}
                  </small>
                )}
              </dd>
            </div>
          )
        })}
      </dl>
      <div className="sale-note">
        <span title={props.offer.reference}>
          {t('50% less than {{model}} in this group', { model: name })}
        </span>
        <Button variant="ghost" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? t('Hide comparison') : t('Compare unit prices')}
          <ChevronDown size={14} aria-hidden />
        </Button>
      </div>
      {showExample && props.example}
    </div>
  )
}
