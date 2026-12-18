import { Combobox } from '@base-ui/react/combobox'
import { useId, useRef, useState, type ReactNode } from 'react'
import { Check, ChevronDown, LoaderCircle, Search, SearchX } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { ClearSearchButton } from '@/components/ui'
import { toIntlLocale } from '@/i18n/languages'

export interface SelectOption {
  value: string
  label: string
  description?: string
  searchText?: string
}

/** Searchable single selection; Base UI owns focus, keyboard navigation and dismissal. */
export function SearchSelect(props: {
  label: string
  hideLabel?: boolean
  value: string
  options: SelectOption[]
  onValueChange: (value: string) => void
  placeholder?: string
  searchPlaceholder?: string
  disabled?: boolean
  loading?: boolean
  gridColumns?: 2 | 3 | 4
  footer?: ReactNode
  popupClassName?: string
  id?: string
  'aria-describedby'?: string
  'aria-invalid'?: boolean
}) {
  const { t, i18n } = useTranslation()
  const generatedId = useId()
  const id = props.id || generatedId
  const [open, setOpen] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const [search, setSearch] = useState('')
  const selected = props.options.find((option) => option.value === props.value) || null
  return (
    <div className="field search-select">
      <label className={props.hideLabel ? 'sr-only' : 'field-label'} htmlFor={id}>
        {props.label}
      </label>
      <Combobox.Root
        items={props.options}
        grid={!!props.gridColumns}
        value={selected}
        open={open && !props.disabled}
        inputValue={search}
        disabled={props.disabled}
        locale={toIntlLocale(i18n.resolvedLanguage)}
        isItemEqualToValue={(item, value) => item.value === value.value}
        filter={(option, query) =>
          `${option.label} ${option.description || ''} ${option.searchText || ''} ${option.value}`
            .toLocaleLowerCase()
            .includes(query.trim().toLocaleLowerCase())
        }
        onInputValueChange={(value, details) => {
          if (details.reason === 'input-change') setSearch(value)
        }}
        onOpenChange={(value) => {
          setOpen(value)
          setSearch('')
        }}
        onValueChange={(option) => {
          if (option) props.onValueChange(option.value)
        }}
      >
        <Combobox.Trigger
          id={id}
          className="input search-select-trigger"
          aria-label={props.label}
          aria-describedby={props['aria-describedby']}
          aria-invalid={props['aria-invalid']}
        >
          <span>{selected?.label || props.placeholder || t('Choose an option')}</span>
          <ChevronDown size={16} aria-hidden />
        </Combobox.Trigger>
        <Combobox.Portal>
          <Combobox.Positioner sideOffset={6} align="start" className="search-select-positioner">
            <Combobox.Popup
              className={`search-select-popup ${props.popupClassName || ''}`}
              aria-busy={props.loading}
            >
              <div className="search-select-search">
                {props.loading ? (
                  <LoaderCircle size={16} className="spin" aria-hidden />
                ) : (
                  <Search size={16} aria-hidden />
                )}
                <Combobox.Input
                  ref={inputRef}
                  className="search-select-query"
                  aria-label={t('Search {{label}}', { label: props.label })}
                  placeholder={props.searchPlaceholder || t('Type to search…')}
                />
                {search && <ClearSearchButton input={inputRef} onClear={() => setSearch('')} />}
              </div>
              <Combobox.Empty className="search-select-empty">
                {!props.loading && <SearchX size={20} aria-hidden />}
                {props.loading ? t('Loading…') : t('No matching options')}
              </Combobox.Empty>
              <Combobox.List className="search-select-list">
                {props.gridColumns ? (
                  <OptionGrid columns={props.gridColumns} loading={props.loading} />
                ) : (
                  (option: SelectOption) => (
                    <Option key={option.value} option={option} loading={props.loading} />
                  )
                )}
              </Combobox.List>
              {props.footer && (
                <div
                  className="search-select-footer"
                  onClickCapture={() => inputRef.current?.focus({ preventScroll: true })}
                >
                  {props.footer}
                </div>
              )}
            </Combobox.Popup>
          </Combobox.Positioner>
        </Combobox.Portal>
      </Combobox.Root>
    </div>
  )
}

function Option(props: { option: SelectOption; loading?: boolean }) {
  const { option } = props
  return (
    <Combobox.Item className="search-select-option" value={option} disabled={props.loading}>
      <span className="search-select-option-copy">
        <strong>{option.label}</strong>
        {option.description && <small>{option.description}</small>}
      </span>
      <Combobox.ItemIndicator className="option-check">
        <Check size={16} aria-hidden />
      </Combobox.ItemIndicator>
    </Combobox.Item>
  )
}

function OptionGrid(props: { columns: number; loading?: boolean }) {
  const options = Combobox.useFilteredItems<SelectOption>()
  return Array.from({ length: Math.ceil(options.length / props.columns) }, (_, index) => {
    const start = index * props.columns
    return (
      <Combobox.Row
        key={index}
        className="search-select-row"
        style={{ gridTemplateColumns: `repeat(${props.columns},minmax(0,1fr))` }}
      >
        {options.slice(start, start + props.columns).map((option) => (
          <Option key={option.value} option={option} loading={props.loading} />
        ))}
      </Combobox.Row>
    )
  })
}
