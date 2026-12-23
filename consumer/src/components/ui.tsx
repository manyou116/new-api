import { Dialog } from '@base-ui/react/dialog'
import { Tooltip } from '@base-ui/react/tooltip'
import { Select as SelectPrimitive } from '@base-ui/react/select'
import { Checkbox as CheckboxPrimitive } from '@base-ui/react/checkbox'
import {
  AlertCircle,
  Check,
  ChevronDown,
  Copy,
  LoaderCircle,
  Minus,
  Search,
  Sparkles,
  X,
} from 'lucide-react'
import {
  useEffect,
  useId,
  useRef,
  type RefObject,
  cloneElement,
  isValidElement,
  type ReactElement,
  type ComponentProps,
  useState,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'

/** Keep the control itself as the trigger so keyboard focus and layout stay intact. */
export function ActionTooltip(props: {
  label: string
  children: ReactElement
  side?: 'top' | 'right'
  disabled?: boolean
}) {
  if (props.disabled) return props.children
  return (
    <Tooltip.Root>
      <Tooltip.Trigger render={props.children} delay={380} />
      <Tooltip.Portal>
        <Tooltip.Positioner
          className="action-tooltip-positioner"
          side={props.side ?? 'top'}
          sideOffset={8}
          collisionPadding={10}
        >
          <Tooltip.Popup role="tooltip" className="action-tooltip">
            {props.label}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}

export function Button(
  props: ButtonHTMLAttributes<HTMLButtonElement> & {
    variant?: 'primary' | 'secondary' | 'ghost' | 'danger'
    busy?: boolean
    showTooltip?: boolean
  },
) {
  const { showTooltip, variant = 'primary', busy, className = '', children, ...rest } = props
  const tooltip = showTooltip && props['aria-label']
  const button = (
    <button
      {...rest}
      type={props.type || 'button'}
      disabled={props.disabled || busy}
      aria-busy={busy || undefined}
      className={`button button-${variant} ${className}`}
    >
      {busy ? (
        <>
          <LoaderCircle className="spin button-loader" size={17} aria-hidden />
          <span className="button-pending-label">{children}</span>
        </>
      ) : (
        children
      )}
    </button>
  )
  return tooltip ? <ActionTooltip label={tooltip}>{button}</ActionTooltip> : button
}
export function Input(props: ComponentProps<'input'>) {
  return <input {...props} className={`input ${props.className || ''}`} />
}
export function ClearSearchButton(props: {
  onClear: () => void
  input: RefObject<HTMLInputElement | null>
  disabled?: boolean
}) {
  const { t } = useTranslation()
  return (
    <Button
      variant="ghost"
      className="search-clear"
      aria-label={t('Clear search')}
      showTooltip
      disabled={props.disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        props.onClear()
        props.input.current?.focus({ preventScroll: true })
      }}
    >
      <X size={14} aria-hidden />
    </Button>
  )
}

export function SearchField(props: {
  label: string
  placeholder?: string
  value: string
  onValueChange: (value: string) => void
  disabled?: boolean
  ref?: RefObject<HTMLInputElement | null>
}) {
  const ownRef = useRef<HTMLInputElement>(null)
  const input = props.ref ?? ownRef
  return (
    <div className="search-field">
      <Search size={17} aria-hidden />
      <Input
        ref={input}
        type="search"
        aria-label={props.label}
        placeholder={props.placeholder ?? props.label}
        value={props.value}
        disabled={props.disabled}
        onChange={(event) => props.onValueChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || !props.value || event.nativeEvent.isComposing) return
          event.preventDefault()
          event.stopPropagation()
          props.onValueChange('')
        }}
      />
      {props.value && (
        <ClearSearchButton
          input={input}
          disabled={props.disabled}
          onClear={() => props.onValueChange('')}
        />
      )}
    </div>
  )
}
export function Select(props: {
  value: string | number
  onValueChange: (value: string) => void
  options: { value: string | number; label: ReactNode; disabled?: boolean }[]
  disabled?: boolean
  required?: boolean
  name?: string
  id?: string
  className?: string
  'aria-label'?: string
  'aria-describedby'?: string
  'aria-invalid'?: boolean
}) {
  const items = props.options.map((option) => ({ ...option, value: String(option.value) }))
  return (
    <SelectPrimitive.Root
      value={String(props.value)}
      items={items}
      disabled={props.disabled}
      required={props.required}
      name={props.name}
      onValueChange={(value) => {
        if (value !== null) props.onValueChange(value)
      }}
    >
      <SelectPrimitive.Trigger
        id={props.id}
        className={`input select-trigger ${props.className || ''}`}
        aria-label={props['aria-label']}
        aria-describedby={props['aria-describedby']}
        aria-invalid={props['aria-invalid']}
      >
        <SelectPrimitive.Value />
        <SelectPrimitive.Icon>
          <ChevronDown size={16} aria-hidden />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Positioner
          alignItemWithTrigger={false}
          sideOffset={6}
          align="start"
          className="select-positioner"
        >
          <SelectPrimitive.Popup className="select-popup">
            <SelectPrimitive.List className="select-list">
              {items.map((option) => (
                <SelectPrimitive.Item
                  key={option.value}
                  value={option.value}
                  disabled={option.disabled}
                  className="select-option"
                >
                  <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText>
                  <SelectPrimitive.ItemIndicator className="option-check">
                    <Check size={16} aria-hidden />
                  </SelectPrimitive.ItemIndicator>
                </SelectPrimitive.Item>
              ))}
            </SelectPrimitive.List>
          </SelectPrimitive.Popup>
        </SelectPrimitive.Positioner>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  )
}
export function Checkbox(
  props: Omit<ComponentProps<typeof CheckboxPrimitive.Root>, 'className' | 'children'> & {
    className?: string
  },
) {
  return (
    <CheckboxPrimitive.Root {...props} className={`checkbox ${props.className || ''}`}>
      <CheckboxPrimitive.Indicator>
        {props.indeterminate ? <Minus size={14} aria-hidden /> : <Check size={14} aria-hidden />}
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  )
}
export function Textarea(props: ComponentProps<'textarea'>) {
  return <textarea {...props} className={`input textarea ${props.className || ''}`} />
}
export function Field(props: {
  label: string
  hint?: ReactNode
  error?: ReactNode
  children: ReactNode
}) {
  const generatedID = useId()
  const child = isValidElement(props.children)
    ? (props.children as ReactElement<{
        id?: string
        'aria-describedby'?: string
        'aria-invalid'?: boolean
      }>)
    : null
  const inputID = child?.props.id || generatedID
  const describedBy =
    [
      child?.props['aria-describedby'],
      props.hint ? `${generatedID}-hint` : '',
      props.error ? `${generatedID}-error` : '',
    ]
      .filter(Boolean)
      .join(' ') || undefined
  return (
    <div className="field">
      <label htmlFor={inputID} className="field-label">
        {props.label}
      </label>
      {child
        ? cloneElement(child, {
            id: inputID,
            'aria-describedby': describedBy,
            'aria-invalid': props.error ? true : child.props['aria-invalid'],
          })
        : props.children}
      {props.hint && (
        <span id={`${generatedID}-hint`} className="field-hint">
          {props.hint}
        </span>
      )}
      {props.error && (
        <span id={`${generatedID}-error`} className="field-error" role="alert">
          {props.error}
        </span>
      )}
    </div>
  )
}
export function Card(props: HTMLAttributes<HTMLDivElement>) {
  return <div {...props} className={`card ${props.className || ''}`} />
}
export function Badge(props: HTMLAttributes<HTMLSpanElement>) {
  return <span {...props} className={`badge ${props.className || ''}`} />
}
export function PageHeader(props: {
  eyebrow?: string
  title: string
  description?: ReactNode
  actions?: ReactNode
  compact?: boolean
}) {
  return (
    <header className={`page-header${props.compact ? ' page-header-compact' : ''}`}>
      <div>
        {props.eyebrow && <span className="eyebrow">{props.eyebrow}</span>}
        <h1>{props.title}</h1>
        {props.description && <p className="muted">{props.description}</p>}
      </div>
      {props.actions && <div className="row">{props.actions}</div>}
    </header>
  )
}
export function LoadingState() {
  const { t } = useTranslation()
  return (
    <div className="state" role="status">
      <LoaderCircle className="spin" size={25} aria-hidden />
      <p>{t('Loading your space…')}</p>
    </div>
  )
}
export function ErrorState(props: {
  error: unknown
  retry?: () => void
  retryLabel?: string
  title?: string
}) {
  const { t } = useTranslation()
  const message =
    props.error instanceof Error
      ? props.error.message
      : t('Something went wrong. Please try again.')
  return (
    <div className="state error-state" role="alert">
      <AlertCircle aria-hidden />
      <h3>{props.title || t('Could not load this content')}</h3>
      <p>
        {t(
          message,
          props.error instanceof Error && 'params' in props.error
            ? (props.error.params as Record<string, unknown>)
            : {},
        )}
      </p>
      {props.retry && (
        <Button variant="secondary" onClick={props.retry}>
          {props.retryLabel ?? t('Try again')}
        </Button>
      )}
    </div>
  )
}
export function EmptyState(props: {
  icon?: typeof Sparkles
  illustration?: boolean
  title: string
  description?: string
  action?: ReactNode
  compact?: boolean
}) {
  const Icon = props.icon || Sparkles
  return (
    <div className={props.compact ? 'state state-compact' : 'state'}>
      {!props.compact && props.illustration && <span className="empty-illustration" aria-hidden />}
      {!props.compact && !props.illustration && (
        <span className="empty-icon">
          <Icon aria-hidden />
        </span>
      )}
      <h3>{props.title}</h3>
      {props.description && <p className="muted">{props.description}</p>}
      {props.action}
    </div>
  )
}
export function Modal(props: {
  open: boolean
  onClose: () => void
  title: ReactNode
  titleAction?: ReactNode
  description?: string
  children: ReactNode
  className?: string
  backdropClassName?: string
}) {
  const { t } = useTranslation()
  const id = useId()
  // Focusing an icon action on open would show its tooltip and consume Escape.
  const popupRef = useRef<HTMLDivElement>(null)
  return (
    <Dialog.Root
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className={`modal-backdrop ${props.backdropClassName || ''}`} />
        <Dialog.Popup
          ref={popupRef}
          initialFocus={props.titleAction ? popupRef : undefined}
          className={`modal ${props.className || ''}`}
          aria-describedby={props.description ? id : undefined}
        >
          <div className="row modal-heading">
            <Dialog.Title>{props.title}</Dialog.Title>
            {props.titleAction}
            <Dialog.Close
              className="button button-ghost icon-button"
              aria-label={t('Close')}
              title={t('Close')}
            >
              <X size={17} aria-hidden />
            </Dialog.Close>
          </div>
          {props.description && (
            <Dialog.Description id={id} className="muted">
              {props.description}
            </Dialog.Description>
          )}
          {props.children}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
export function ConfirmDialog(props: {
  open: boolean
  onClose: () => void
  onConfirm: () => void
  title: string
  description?: string
  busy?: boolean
  confirmVariant?: 'primary' | 'danger'
}) {
  const { t } = useTranslation()
  const variant = props.confirmVariant ?? 'danger'
  return (
    <Modal
      open={props.open}
      onClose={props.onClose}
      description={props.description}
      className="confirm-dialog"
      title={
        <>
          <span className={`confirm-icon confirm-icon-${variant}`}>
            <AlertCircle size={19} aria-hidden />
          </span>
          {props.title}
        </>
      }
    >
      <div className="dialog-actions">
        <Button variant="secondary" onClick={props.onClose} disabled={props.busy}>
          {t('Cancel')}
        </Button>
        <Button variant={variant} onClick={props.onConfirm} busy={props.busy}>
          {t('Confirm')}
        </Button>
      </div>
    </Modal>
  )
}
export function CopyButton(props: {
  variant?: 'primary' | 'secondary' | 'ghost'
  onCopied?: () => void
  value: string
  label?: string
  iconOnly?: boolean
  children?: ReactNode
  tooltip?: string
  className?: string
}) {
  const { t } = useTranslation()
  const [result, setResult] = useState<{ value: string; ok: boolean } | null>(null)
  const current = result?.value === props.value ? result : null
  const copied = current?.ok
  const label = copied ? t('Copied') : props.label || t('Copy')
  useEffect(() => {
    if (!result?.ok) return
    const timeout = window.setTimeout(() => setResult(null), 2200)
    return () => window.clearTimeout(timeout)
  }, [result])
  const button = (
    <Button
      variant={props.variant || 'ghost'}
      className={props.className}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(props.value)
          setResult({ value: props.value, ok: true })
          props.onCopied?.()
        } catch {
          setResult({ value: props.value, ok: false })
        }
      }}
      aria-label={label}
      showTooltip={props.iconOnly && !props.tooltip}
      data-copied={copied || undefined}
    >
      {props.children}
      {copied ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
      {!props.iconOnly && !props.children && (props.label || label)}
    </Button>
  )
  return (
    <span className={props.iconOnly ? 'copy-control copy-icon-only' : 'copy-control'}>
      {props.tooltip ? (
        <ActionTooltip label={copied ? label : props.tooltip}>{button}</ActionTooltip>
      ) : (
        button
      )}
      <span className="sr-only" aria-live="polite">
        {copied ? t('Copied') : null}
      </span>
      {current && !current.ok && (
        <span role="alert" className="field-error">
          {t('Copy failed. Select and copy the text manually.')}
        </span>
      )}
    </span>
  )
}
