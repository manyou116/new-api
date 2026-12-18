import { useEffect, useState } from 'react'
import { Check, Monitor, Moon, Sun } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { languages } from '@/i18n/languages'
import { Button, Field, Modal, Select } from './ui'
import './preferences.css'

const themeKey = 'new-api-consumer:theme'
const themes = [
  { id: 'system', label: 'Follow system', icon: Monitor },
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'dark', label: 'Dark', icon: Moon },
] as const

function themePreference(value: unknown) {
  return value === 'dark' || value === 'light' ? value : 'system'
}

export function Preferences() {
  const { t, i18n } = useTranslation()
  const [theme, setTheme] = useState<(typeof themes)[number]['id']>(() => {
    try {
      return themePreference(localStorage.getItem(themeKey))
    } catch {
      return 'system'
    }
  })
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const syncTheme = (event: Event) => {
      setTheme(themePreference((event as CustomEvent).detail))
    }
    const syncTabs = (event: StorageEvent) => {
      if (event.key === themeKey || event.key === null) setTheme(themePreference(event.newValue))
    }
    window.addEventListener('factory:theme-change', syncTheme)
    window.addEventListener('storage', syncTabs)
    return () => {
      window.removeEventListener('factory:theme-change', syncTheme)
      window.removeEventListener('storage', syncTabs)
    }
  }, [])
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      document.documentElement.dataset.theme =
        theme === 'system' ? (media.matches ? 'dark' : 'light') : theme
    }
    apply()
    if (theme !== 'system') return
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [theme])
  return (
    <>
      <Button
        variant="ghost"
        className="icon-button"
        aria-label={t('Appearance and language')}
        showTooltip
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        {theme === 'dark' ? <Moon size={18} /> : <Sun size={18} />}
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={t('Make yourself at home')}
        className="preferences-modal"
      >
        <div className="stack">
          <fieldset className="theme-options">
            <legend className="field-label">{t('Appearance')}</legend>
            <div className="theme-options-grid">
              {themes.map(({ id, label, icon: Icon }) => (
                <Button
                  key={id}
                  variant="ghost"
                  className="theme-choice"
                  aria-pressed={theme === id}
                  onClick={() => {
                    try {
                      localStorage.setItem(themeKey, id)
                    } catch {
                      // Restricted storage still allows a change for this page.
                    }
                    window.dispatchEvent(new CustomEvent('factory:theme-change', { detail: id }))
                  }}
                >
                  <span className="theme-preview" data-palette={id} aria-hidden>
                    {theme === id && <Check size={13} strokeWidth={3} />}
                  </span>
                  <span className="theme-caption">
                    <Icon size={14} aria-hidden />
                    {t(label)}
                  </span>
                </Button>
              ))}
            </div>
          </fieldset>
          <Field label={t('Language')}>
            <Select
              value={i18n.resolvedLanguage || i18n.language}
              onValueChange={(value) => void i18n.changeLanguage(value)}
              options={languages.map((lang) => ({ value: lang.id, label: lang.label }))}
            />
          </Field>
        </div>
      </Modal>
    </>
  )
}
