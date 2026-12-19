import { useTranslation } from 'react-i18next'
import type { PricingModel } from '@/lib/catalog'
import { modelLabel } from '@/lib/model-name'
import { CopyButton } from './ui'
import './model-name.css'

export function ModelName(props: { model: PricingModel; copy?: boolean }) {
  const { t } = useTranslation()
  const id = props.model.model_name
  const label = modelLabel(props.model)
  const gpt = /^(GPT-(?:[0-9.]+o?)|GPT Image [0-9.]+) (.+)$/.exec(label)
  const name = gpt ? (
    <>
      {gpt[1]} <span className="model-variant">{gpt[2]}</span>
    </>
  ) : (
    label
  )
  if (!props.copy)
    return (
      <span className="model-display-name" title={id}>
        {name}
      </span>
    )
  const action = t('Copy model ID')
  return (
    <CopyButton
      className="model-name-copy"
      value={id}
      label={`${label} · ${action}`}
      tooltip={`${action} · ${id}`}
    >
      <span className="model-display-name">{name}</span>
    </CopyButton>
  )
}
