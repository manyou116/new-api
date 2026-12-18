import { useId, useState } from 'react'
import { ArrowRight, CalendarDays, Clock3 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Calendar } from '@/components/calendar'
import { Button, Field, Input, Modal } from '@/components/ui'

type Preset = 'week' | 'month' | 'last30'

export interface OrderDateRange {
  kind: Preset | 'custom'
  from: string
  through: string
}

const maxRangeSeconds = 366 * 86400

function dateInputValue(date: Date) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000)
  return local.toISOString().slice(0, 10)
}

function parseDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined
  const date = new Date(value + 'T00:00:00')
  // Reject dates such as February 31 that Date would roll into the next month.
  if (!Number.isFinite(+date) || dateInputValue(date) !== value) return undefined
  return date
}

export function orderDatePreset(kind: Preset, today = new Date()): OrderDateRange {
  const start = new Date(today)
  if (kind === 'month') start.setDate(1)
  else start.setDate(start.getDate() - (kind === 'week' ? 6 : 29))
  return { kind, from: dateInputValue(start), through: dateInputValue(today) }
}

// Use local midnights rather than elapsed 24-hour increments across DST changes.
export function orderDateBounds(range: OrderDateRange) {
  const start = new Date(range.from + 'T00:00:00')
  const end = new Date(range.through + 'T00:00:00')
  end.setDate(end.getDate() + 1)
  return { start: start.getTime() / 1000, end: end.getTime() / 1000 }
}

export function OrderDateFilter(props: {
  value: OrderDateRange
  onChange: (value: OrderDateRange) => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  function preset(kind: Preset, label: string) {
    return (
      <Button
        variant="ghost"
        aria-pressed={props.value.kind === kind}
        onClick={() => props.onChange(orderDatePreset(kind))}
      >
        {label}
      </Button>
    )
  }
  return (
    <>
      <div className="order-date-presets segmented" role="group" aria-label={t('Date range')}>
        <span>
          {preset('week', t('Last 7 days'))}
          {preset('last30', t('Last 30 days'))}
        </span>
        <span>
          {preset('month', t('This month'))}
          <Button
            variant="ghost"
            aria-haspopup="dialog"
            aria-pressed={props.value.kind === 'custom'}
            aria-expanded={open}
            onClick={() => setOpen(true)}
          >
            <CalendarDays size={16} aria-hidden="true" />
            {t('Custom')}
          </Button>
        </span>
      </div>
      {open && (
        <DateRangeDialog
          value={props.value}
          onClose={() => setOpen(false)}
          onApply={(next) => {
            props.onChange(next)
            setOpen(false)
          }}
        />
      )}
    </>
  )
}

function DateRangeDialog(props: {
  value: OrderDateRange
  onClose: () => void
  onApply: (value: OrderDateRange) => void
}) {
  const { t } = useTranslation()
  const [draft, setDraft] = useState(props.value)
  const [month, setMonth] = useState(() => parseDate(props.value.through))
  const [error, setError] = useState(false)
  const [preview, setPreview] = useState<Date>()
  const messageId = useId()
  const today = new Date()
  const from = parseDate(draft.from)
  const to = parseDate(draft.through)
  const { start, end } = orderDateBounds(draft)
  const invalidStart = !from || start <= 0 || from > today
  const invalidEnd = !to || to > today || end <= start || end - start > maxRangeSeconds
  const waitingForEnd = !invalidStart && !draft.through

  function editDate(field: 'from' | 'through', input: string) {
    // Accept eight digits from a phone keypad as well as a pasted ISO date.
    const value = input.replace(/^(\d{4})-?(\d{2})-?(\d{2})$/, '$1-$2-$3')
    setDraft({ ...draft, [field]: value })
    setError(false)
    const date = parseDate(value)
    if (date && date <= today && +date > 0) setMonth(date)
  }

  return (
    <Modal
      open
      className="date-time-picker-modal order-date-modal"
      onClose={props.onClose}
      title={t('Date range')}
    >
      <form
        className="stack"
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          if (invalidStart || invalidEnd) {
            setError(true)
            return
          }
          props.onApply({ ...draft, kind: 'custom' })
        }}
      >
        <div className="order-custom-dates">
          <Field label={t('From')}>
            <Input
              value={draft.from}
              inputMode="numeric"
              autoComplete="off"
              placeholder="YYYY-MM-DD"
              required
              aria-invalid={error && invalidStart}
              aria-describedby={messageId}
              onChange={(event) => editDate('from', event.target.value)}
            />
          </Field>
          <ArrowRight size={16} aria-hidden />
          <Field label={t('Until')}>
            <Input
              value={draft.through}
              inputMode="numeric"
              autoComplete="off"
              placeholder="YYYY-MM-DD"
              required
              aria-invalid={error && invalidEnd}
              aria-describedby={messageId}
              onChange={(event) => editDate('through', event.target.value)}
            />
          </Field>
        </div>
        <Calendar
          mode="range"
          required
          resetOnSelect
          month={month}
          onMonthChange={(next) => {
            setPreview(undefined)
            setMonth(next)
          }}
          fixedWeeks={false}
          startMonth={new Date(1970, 0)}
          endMonth={today}
          disabled={{ after: today }}
          selected={!invalidStart ? { from, to: invalidEnd ? undefined : to } : undefined}
          modifiers={
            waitingForEnd && from && preview
              ? { preview: preview < from ? { from: preview, to: from } : { from, to: preview } }
              : undefined
          }
          modifiersClassNames={{ preview: 'range-preview' }}
          onDayMouseEnter={(day, modifiers) => {
            if (waitingForEnd && !modifiers.disabled) setPreview(day)
          }}
          onDayMouseLeave={() => setPreview(undefined)}
          onSelect={(range) => {
            if (!range.from) return
            setPreview(undefined)
            setDraft({
              kind: 'custom',
              from: dateInputValue(range.from),
              through: range.to ? dateInputValue(range.to) : '',
            })
            setError(false)
          }}
        />
        <div id={messageId} className="order-date-feedback field-hint" aria-live="polite">
          <span className="calendar-zone" aria-hidden={error || waitingForEnd}>
            <Clock3 size={14} aria-hidden />
            {t('Uses your device time zone.')}
          </span>
          <span className="calendar-zone" aria-hidden={error || !waitingForEnd}>
            <CalendarDays size={14} aria-hidden />
            {t('Choose the end date, or select the same day again.')}
          </span>
          {error && (
            <span className="field-error" role="alert">
              {t('Choose a valid date range of up to 366 days.')}
            </span>
          )}
        </div>
        <div className="dialog-actions">
          <Button variant="secondary" onClick={props.onClose}>
            {t('Cancel')}
          </Button>
          <Button type="submit">{t('Apply filters')}</Button>
        </div>
      </form>
    </Modal>
  )
}
