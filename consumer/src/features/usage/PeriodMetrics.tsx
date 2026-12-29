import { useTranslation } from 'react-i18next'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import type { UsagePoint } from './chart'

export interface PeriodUsage {
  input_tokens: number
  output_tokens: number
  requests: number
  cache_read: number
  cache_input: number
  days: UsagePoint[]
}

export function PeriodMetrics({ usage }: { usage: PeriodUsage }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const { input_tokens: input, output_tokens: output, cache_read: read, cache_input: known } = usage
  const total = input + output
  const parts = [
    { label: t('Cached input'), value: read, color: 'var(--usage-cache)' },
    { label: t('Other input'), value: input - read, color: 'var(--usage-input)' },
    { label: t('Output tokens'), value: output, color: 'var(--usage-output)' },
  ]
  const share =
    known > 0 ? formatNumber((read / known) * 100, locale, { maximumFractionDigits: 2 }) + '%' : '—'
  return (
    <>
      <div className="period-totals">
        <div>
          <span>{t('Token usage')}</span>
          <strong>{formatNumber(total, locale)}</strong>
        </div>
        <div>
          <span>{t('Requests')}</span>
          <strong>{formatNumber(usage.requests, locale)}</strong>
        </div>
      </div>
      <div className="period-breakdown">
        <div className="period-input">
          <span>
            {t('Input tokens')} <b>{formatNumber(input, locale)}</b>
          </span>
          <span>
            {t('Cache read share')} <b>{share}</b>
          </span>
        </div>
        <div className="period-bar" aria-hidden>
          {parts.map(
            (part) =>
              part.value > 0 && (
                <span key={part.label} style={{ background: part.color, flex: part.value }} />
              ),
          )}
        </div>
        <div className="period-legend">
          {parts.map((part) => (
            <div key={part.label}>
              <span>
                <i style={{ background: part.color }} />
                {part.label}
              </span>
              <b>
                {part === parts[0] && !known && input > 0 ? '—' : formatNumber(part.value, locale)}
              </b>
            </div>
          ))}
        </div>
        {known < input && (
          <small className="muted">
            {t('Cache share uses only inputs with recorded cache data.')}
          </small>
        )}
      </div>
    </>
  )
}
