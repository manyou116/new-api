import { DayPicker, labelDayButton, type DayPickerProps } from 'react-day-picker'
import { enUS, fr, ja, ru, vi, zhCN, zhTW } from 'react-day-picker/locale'
import { useTranslation } from 'react-i18next'
import { toIntlLocale, toSupportedLanguage } from '@/i18n/languages'
import 'react-day-picker/style.css'
import './date-time-picker.css'

const calendarLocales = { en: enUS, zh: zhCN, 'zh-TW': zhTW, fr, ja, ru, vi }

export function Calendar(props: DayPickerProps) {
  const { t, i18n } = useTranslation()
  const language = toSupportedLanguage(i18n.resolvedLanguage || i18n.language) ?? 'en'
  const locale = toIntlLocale(language)
  const today = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(0, 'day')
  return (
    <DayPicker
      navLayout="around"
      fixedWeeks
      showOutsideDays
      locale={calendarLocales[language]}
      labels={{
        labelNext: () => t('Next month'),
        labelPrevious: () => t('Previous month'),
        labelDayButton: (day, modifiers, options, dateLib) =>
          [
            modifiers.today && today,
            labelDayButton(day, {}, options, dateLib),
            modifiers.selected && t('Selected'),
          ]
            .filter(Boolean)
            .join(', '),
      }}
      {...props}
    />
  )
}
