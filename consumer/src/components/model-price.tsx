import { useState, useSyncExternalStore } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { toIntlLocale } from '@/i18n/languages'
import { getAuthSnapshot, subscribeAuth } from '@/lib/auth-state'
import './model-price.css'
import { request } from '@/lib/api'
import { formatDisplayCurrencyFromUSD, formatMoney, formatNumber } from '@/lib/format'
import type { SiteStatus } from '@/lib/status'
import { Button, Field, Input, Badge } from './ui'
interface Quote {
  billing_explanation?: {
    status: string
    unit_prices?: Record<string, number>
    context_rates?: ContextPrices
  }
  supports_token_input?: boolean
  provider?: string
  label: string
  billing_mode: string
  billing_unit: string
  usd?: number
  base_price_usd?: number
  price_scope?: string
  quota?: number
  matched_tier?: string
  usage_facts?: Record<string, unknown>
  request_rules?: Array<{ cond: string; multiplier: number; matched: boolean }>
  unavailable_reason?: string
}
export interface ContextPrices {
  threshold: number
  within: Record<string, number>
  above: Record<string, number> | null
  progressive_input: boolean
}
export interface HalfPrice {
  reference: string
  reference_display_name?: string
  expires_at: number
  rates: ContextPrices
}
interface QuoteResponse {
  half_price?: HalfPrice
  supports_image_count?: boolean
  group: string
  group_ratio: number
  quotes: Quote[]
  input_tokens: number
  output_tokens: number
  image_count: number
}

/** A server-issued request price, never derived from catalog ratios in the browser. */
export function RequestPrice(props: { quote: Quote; imageCount?: number; detailed?: boolean }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const base = props.quote.price_scope === 'base'
  const amount = base ? props.quote.base_price_usd : props.quote.usd
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) return null
  return (
    <div className="request-price">
      <span className="request-price-label">
        {base ? t('Base price') : t('Per-request pricing')}
      </span>
      <div className="request-price-amount">
        <strong>{formatMoney(amount, 'USD', locale)}</strong>
        <span>{t('per request')}</span>
      </div>
      {base && <small>{t('One image · service plan multiplier included')}</small>}
      {!base && props.imageCount !== undefined && (
        <small>{t('One request · {{count}} image(s)', { count: props.imageCount })}</small>
      )}
      {base && props.detailed && (
        <p className="price-note muted">
          {t('Base price for one image. Quantity, size and quality may change the final charge.')}
        </p>
      )}
    </div>
  )
}
export function useModelQuote(
  model: string,
  group: string,
  sample = { input: 1000, output: 1000, images: 1 },
  enabled = true,
  planId?: number,
) {
  const identity = useSyncExternalStore(subscribeAuth, () => {
    const auth = getAuthSnapshot()
    return `${auth.user?.id || 'public'}:${auth.session?.sid || 'anonymous'}:${auth.user?.group || ''}`
  })
  return useQuery<QuoteResponse>({
    queryKey: ['model-price', identity, model, group, sample, planId],
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === identity &&
      previousQuery.queryKey[2] === model &&
      previousQuery.queryKey[3] === group &&
      previousQuery.queryKey[5] === planId
        ? previous
        : undefined,
    queryFn: async ({ signal, client, queryKey }) => {
      const endpoint = planId
        ? `/api/subscription/plans/${planId}/pricing/quote`
        : '/api/pricing/quote'
      const response = await request<QuoteResponse>(
        `${endpoint}?model=${encodeURIComponent(model)}&group=${encodeURIComponent(group)}&input_tokens=${sample.input}&output_tokens=${sample.output}&image_count=${sample.images}`,
        { signal },
      )
      // Re-sort the open catalog when an offer changes, without polling the
      // entire model list for every visitor.
      const previous = client.getQueryData<QuoteResponse>(queryKey)
      if (
        previous &&
        (previous.half_price?.reference !== response.half_price?.reference ||
          previous.half_price?.expires_at !== response.half_price?.expires_at)
      ) {
        void client.invalidateQueries({ queryKey: [planId ? 'plan-pricing' : 'catalog'] })
      }
      return {
        ...response,
        input_tokens: response.input_tokens ?? sample.input,
        output_tokens: response.output_tokens ?? sample.output,
        image_count: response.image_count ?? sample.images,
      }
    },
    enabled: enabled && !!model && !!group && group !== 'auto',
    retry: false,
    staleTime: 30_000,
    refetchInterval: (query) => (query.state.data?.half_price ? 60_000 : false),
  })
}

export function ModelPrice(props: {
  model: string
  group: string
  planId?: number
  compact?: boolean
  showUnitPrices?: boolean
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [draft, setDraft] = useState({ input: 1000, output: 1000, images: 1 })
  const [sample, setSample] = useState(draft)
  const query = useModelQuote(props.model, props.group, sample, true, props.planId)
  const data = query.error ? undefined : query.data
  const sampleMatches =
    !query.isPlaceholderData &&
    Boolean(
      data &&
      data.input_tokens === sample.input &&
      data.output_tokens === sample.output &&
      data.image_count === sample.images,
    )
  const requestOnly =
    Boolean(data?.quotes.length) &&
    data!.quotes.every((quote) => quote.billing_unit === 'request' && !quote.supports_token_input)
  const baseOnly = requestOnly && data!.quotes.every((quote) => quote.price_scope === 'base')
  let statusText = ''
  if (query.isPending) statusText = t('Checking current prices…')
  else if (query.isFetching && !sampleMatches) statusText = t('Updating price for this example…')
  if (props.group === 'auto')
    return (
      <p className="muted price-note">
        {t(
          'Automatic routing chooses the final service group. Select a specific plan to compare prices.',
        )}
      </p>
    )
  return (
    <div
      aria-busy={query.isFetching}
      className={`model-price ${props.compact ? 'compact-price' : ''}`}
    >
      {!props.compact && !requestOnly && data && (
        <p className="muted price-note">
          {t(
            'Tokens measure text processed by the model. Your service plan multiplier adjusts its price.',
          )}
        </p>
      )}
      {!props.compact && data && !baseOnly && (
        <form
          className="quote-form"
          onSubmit={(e) => {
            e.preventDefault()
            setSample({ ...draft })
          }}
        >
          {!requestOnly && (
            <>
              <Field label={t('Input tokens')}>
                <Input
                  type="number"
                  min={0}
                  max={1000000}
                  required
                  value={draft.input}
                  onChange={(e) => setDraft({ ...draft, input: Number(e.target.value) })}
                />
              </Field>
              <Field label={t('Output tokens')}>
                <Input
                  type="number"
                  min={0}
                  max={1000000}
                  required
                  value={draft.output}
                  onChange={(e) => setDraft({ ...draft, output: Number(e.target.value) })}
                />
              </Field>
            </>
          )}
          {data?.supports_image_count && (
            <Field label={t('Images')}>
              <Input
                type="number"
                min={1}
                max={128}
                required
                value={draft.images}
                onChange={(e) => setDraft({ ...draft, images: Number(e.target.value) })}
              />
            </Field>
          )}
          <Button variant="secondary" type="submit" busy={query.isFetching}>
            {t('Calculate')}
          </Button>
        </form>
      )}
      <span className="muted quote-status" role="status">
        {statusText}
      </span>
      {query.error && (
        <div className="price-note" role="alert">
          <span>{t('Price preview is unavailable. Please try again.')}</span>
          <Button variant="ghost" onClick={() => void query.refetch()}>
            {t('Try again')}
          </Button>
        </div>
      )}
      {data?.quotes.map((quote, index) => {
        let content
        if (
          quote.price_scope === 'base' &&
          quote.billing_unit === 'request' &&
          typeof quote.base_price_usd === 'number' &&
          Number.isFinite(quote.base_price_usd) &&
          quote.base_price_usd >= 0
        ) {
          content = (
            <>
              <RequestPrice quote={quote} detailed={!props.compact} />
              {!props.compact && (
                <p className="price-note muted">
                  {t('Includes {{ratio}}× service plan multiplier', {
                    ratio: data!.group_ratio,
                  })}
                </p>
              )}
            </>
          )
        } else if (
          quote.unavailable_reason ||
          typeof quote.usd !== 'number' ||
          !Number.isFinite(quote.usd) ||
          quote.usd < 0
        ) {
          content = (
            <p className="muted price-note">
              {t(quote.unavailable_reason || 'Price preview is unavailable. Please try again.')}
            </p>
          )
        } else {
          content = (
            <>
              {quote.billing_unit === 'request' ? (
                <RequestPrice
                  quote={quote}
                  imageCount={data?.supports_image_count ? data.image_count : undefined}
                />
              ) : (
                <div className="row quote-amount">
                  <strong>{formatMoney(quote.usd!, 'USD', locale)}</strong>
                  <span className="muted">{t('for this example')}</span>
                </div>
              )}
              {quote.billing_unit === 'token' && (
                <p className="price-note muted">
                  {t('{{input}} input + {{output}} output tokens', {
                    input: formatNumber(data?.input_tokens ?? sample.input, locale),
                    output: formatNumber(data?.output_tokens ?? sample.output, locale),
                  })}
                </p>
              )}
              {quote.billing_unit === 'usage' && (
                <p className="price-note muted">{t(quote.label)}</p>
              )}
              <p className="price-note">
                {t('Includes {{ratio}}× service plan multiplier', {
                  ratio: data!.group_ratio,
                })}
              </p>
              {!props.compact && quote.billing_unit === 'token' && (
                <PriceExplanation value={quote.billing_explanation} />
              )}
              {props.compact && props.showUnitPrices && quote.billing_unit === 'token' && (
                <details className="quote-unit-prices">
                  <summary>{t('Token unit prices')}</summary>
                  <PriceExplanation value={quote.billing_explanation} />
                </details>
              )}
              {quote.matched_tier && !props.compact && (
                <p className="price-note">
                  {t('Pricing tier')}: {quote.matched_tier}
                </p>
              )}
              {quote.usage_facts && (
                <dl className="details-list">
                  {Object.entries(quote.usage_facts).map(([key, value]) => (
                    <div key={key}>
                      <dt>{key}</dt>
                      <dd>{String(value)}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {!props.compact &&
                quote.request_rules?.map((rule, n) => (
                  <p className="price-note" key={n}>
                    {rule.cond} · {rule.multiplier}× ·{' '}
                    {rule.matched ? t('Applied') : t('Not applied')}
                  </p>
                ))}
            </>
          )
        }
        return (
          <div key={`${quote.provider || ''}-${index}`} className="quote-result">
            {quote.provider && <Badge>{quote.provider}</Badge>}
            {content}
          </div>
        )
      })}
      {!props.compact && !baseOnly && (
        <p className="muted price-note">
          {t(
            'A server-calculated example, not a fixed quote. Context, cache, tools and request options may change the final charge. Actual usage is settled by New API.',
          )}
        </p>
      )}
    </div>
  )
}

export const tokenPriceLabels: Record<string, string> = {
  p: 'Input tokens',
  c: 'Output tokens',
  cr: 'Cache read tokens',
  cc: 'Cache write tokens',
  cc1h: 'Cache write tokens (1h)',
  cc12h: 'Cache write tokens',
  img: 'Billable image input tokens',
  img_o: 'Billable image output tokens',
  img_cr: 'Image cache tokens',
  ai: 'Audio input tokens',
  ao: 'Billable audio output tokens',
}

/** Shared receipt layout. Each pricing path supplies its own formatted amounts. */
export function ChargeTable(props: {
  lines: { key: string; label: string; quantity?: number; price: string; cost: string }[]
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const tokens = t('Billable tokens')
  const unitPrice = t('Price per million tokens')
  return (
    <div className="billing-price-scroll">
      <table
        className="consumer-table billing-price-table billing-charge-table"
        aria-label={t('Charge calculation')}
      >
        <thead>
          <tr>
            <th scope="col">{t('Billing item')}</th>
            <th scope="col">{tokens}</th>
            <th scope="col">{unitPrice}</th>
            <th scope="col">{t('Cost')}</th>
          </tr>
        </thead>
        <tbody>
          {props.lines.map(({ key, label, quantity, price, cost }) => (
            <tr key={key}>
              <th scope="row">{label}</th>
              <td data-label={tokens}>
                {quantity === undefined ? '—' : formatNumber(quantity, locale)}
              </td>
              <td data-label={unitPrice}>{price}</td>
              <td>{cost}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Read-only server explanation; this component never calculates a bill. */
export function PriceExplanation(props: {
  value: unknown
  historical?: boolean
  quantities?: Record<string, unknown>
  siteStatus?: SiteStatus
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const data =
    props.value && typeof props.value === 'object' && !Array.isArray(props.value)
      ? (props.value as Record<string, unknown>)
      : {}
  const prices = data.unit_prices

  if (
    data.status !== 'available' ||
    !prices ||
    typeof prices !== 'object' ||
    Array.isArray(prices)
  ) {
    return (
      <p className="muted price-note">
        {t(
          props.historical && (!data.status || data.status === 'snapshot_unavailable')
            ? 'Historical unit prices were not recorded. Current prices are not substituted.'
            : 'This pricing rule cannot be separated into token unit prices.',
        )}
      </p>
    )
  }
  const unitPrices = Object.entries(tokenPriceLabels).flatMap(([key, label]) => {
    const rate: unknown = (prices as Record<string, unknown>)[key]
    return typeof rate === 'number' && Number.isFinite(rate) && rate >= 0
      ? [{ key, label, rate }]
      : []
  })
  return (
    <section aria-label={t('Token unit prices')}>
      <p className="price-note">
        {t(
          props.historical
            ? 'Recorded unit prices include the applied group multiplier.'
            : 'Current unit prices include the service plan multiplier.',
        )}
      </p>
      {props.quantities ? (
        <ChargeTable
          lines={unitPrices.map(({ key, label, rate }) => {
            const recorded = props.quantities?.[key]
            const quantity =
              typeof recorded === 'number' && Number.isSafeInteger(recorded) && recorded >= 0
                ? recorded
                : undefined
            const cost = quantity === undefined ? undefined : (quantity / 1_000_000) * rate
            return {
              key,
              label: t(label) + (key === 'cc12h' ? ' (12h)' : ''),
              quantity,
              price: formatDisplayCurrencyFromUSD(rate, props.siteStatus, locale, {
                minimumFractionDigits: 2,
                maximumFractionDigits: 8,
              }),
              cost:
                cost === undefined || !Number.isFinite(cost)
                  ? '—'
                  : formatDisplayCurrencyFromUSD(cost, props.siteStatus, locale, {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 10,
                    }),
            }
          })}
        />
      ) : (
        <dl className="details-list">
          {unitPrices.map(({ key, label, rate }) => (
            <div key={key}>
              <dt>
                {t(label)}
                {key === 'cc12h' && ' (12h)'}
              </dt>
              <dd>
                {t('{{price}} per million tokens', { price: formatMoney(rate, 'USD', locale) })}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {Array.isArray(data.cache_included) && data.cache_included.length > 0 && (
        <p className="muted price-note">
          {t('Cache reads without a separate price use the input token price.')}
        </p>
      )}
    </section>
  )
}
