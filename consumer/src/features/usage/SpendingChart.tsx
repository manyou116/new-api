import { useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui'
import { formatNumber, formatQuota } from '@/lib/format'
import { useStatus } from '@/lib/status'
import { toIntlLocale } from '@/i18n/languages'
import type { DailyUsage } from './chart'

export function SpendingChart(props: { daily: DailyUsage[]; compact?: boolean; scoped?: boolean }) {
  const { t, i18n } = useTranslation()
  const site = useStatus()
  const detailID = useId()
  const keyboardNavigation = useRef(false)
  const [selectedDate, setSelectedDate] = useState<number | null>(null)
  const selected = props.daily.find((day) => day.date === selectedDate) || props.daily.at(-1)
  const [metric, setMetric] = useState<'quota' | 'token_used' | 'count'>('quota')
  const metrics = { quota: t('Cost'), token_used: t('Token usage'), count: t('Requests') }
  const peak = Math.max(0, ...props.daily.map((day) => day[metric] ?? 0))
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const lastDay = props.daily.length - 1
  const labelInterval = Math.max(1, Math.ceil(lastDay / 5))
  const dateFormat = new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
  const shortDateFormat = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' })
  const dayFormat = new Intl.DateTimeFormat(locale, { day: 'numeric' })
  if (!selected) return null
  return (
    <div className={props.compact ? 'spending-chart spending-chart-compact' : 'spending-chart'}>
      {props.compact && (
        <div className="segmented usage-switch" role="group" aria-label={t('Trend metric')}>
          {(['quota', 'token_used', 'count'] as const).map((key) => (
            <Button
              key={key}
              variant="ghost"
              aria-pressed={key === metric}
              onClick={() => setMetric(key)}
            >
              {metrics[key]}
            </Button>
          ))}
        </div>
      )}
      {!props.compact && (
        <p className="muted">{t('Hover, focus or tap a day to inspect spending.')}</p>
      )}
      <div
        className="spending-plot"
        role="group"
        aria-label={metric === 'quota' ? t('Daily spending chart') : metrics[metric]}
        onKeyDown={(event) => {
          keyboardNavigation.current = true
          if (event.altKey || event.metaKey || event.ctrlKey) return
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
          const days = Array.from(event.currentTarget.querySelectorAll('button'))
          const current = days.findIndex((button) => button === event.target)
          if (current < 0) return
          event.preventDefault()
          if (event.key === 'Home') days[0]?.focus()
          else if (event.key === 'End') days.at(-1)?.focus()
          else days[current + (event.key === 'ArrowRight' ? 1 : -1)]?.focus()
        }}
      >
        {!props.compact && (
          <div className="spending-axis" aria-label={t('Cost')}>
            {[1, 0.5, 0].map((ratio) => (
              <span key={ratio}>{formatQuota(peak * ratio, site.data, locale)}</span>
            ))}
          </div>
        )}
        <div
          className="spending-bars"
          style={{ minWidth: `${props.daily.length * (props.compact ? 14 : 20)}px` }}
        >
          {props.daily.map((day, index) => (
            <Button
              variant="ghost"
              className="spending-day"
              key={day.date}
              aria-label={`${dateFormat.format(day.date * 1000)}: ${metric === 'quota' ? formatQuota(day.quota, site.data, locale) : metrics[metric] + ': ' + formatNumber(day[metric] ?? 0, locale)}`}
              tabIndex={selected.date === day.date ? 0 : -1}
              aria-pressed={selected.date === day.date}
              aria-describedby={detailID}
              onMouseEnter={() => {
                if (!keyboardNavigation.current) setSelectedDate(day.date)
              }}
              onPointerMove={() => {
                if (!keyboardNavigation.current) return
                keyboardNavigation.current = false
                setSelectedDate(day.date)
              }}
              onFocus={() => setSelectedDate(day.date)}
              onClick={() => setSelectedDate(day.date)}
            >
              <span className="spending-bar-track" aria-hidden>
                <span
                  className="spending-bar"
                  data-empty={!day[metric] || undefined}
                  style={{ height: `${peak ? ((day[metric] ?? 0) / peak) * 100 : 0}%` }}
                />
              </span>
              {props.compact ? (
                <span className="spending-day-number" aria-hidden>
                  {formatNumber(new Date(day.date * 1000).getDate(), locale)}
                </span>
              ) : (
                <span className="spending-date" aria-hidden>
                  {(index === lastDay ||
                    (index % labelInterval === 0 && lastDay - index >= labelInterval)) && (
                    <>
                      <span className="spending-date-long">
                        {shortDateFormat.format(day.date * 1000)}
                      </span>
                      <span className="spending-date-short">
                        {dayFormat.format(day.date * 1000)}
                      </span>
                    </>
                  )}
                </span>
              )}
            </Button>
          ))}
        </div>
      </div>
      <div
        id={detailID}
        className="spending-selection"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        <strong>{dateFormat.format(selected.date * 1000)}</strong>
        <span>
          {t('Cost')}: <strong>{formatQuota(selected.quota, site.data, locale)}</strong>
        </span>
        {(props.compact || selected.count !== undefined) && (
          <span>
            {t('Requests')}: {formatNumber(selected.count ?? 0, locale)}
          </span>
        )}
        {(props.compact || selected.token_used !== undefined) && (
          <span>
            {t('Tokens')}: {formatNumber(selected.token_used ?? 0, locale)}
          </span>
        )}
      </div>
      {props.compact && !props.scoped && (
        <p className="muted">
          {t('All models and groups. Dashboard data can take a few minutes to update.')}
        </p>
      )}
    </div>
  )
}
