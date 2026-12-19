import { Percent } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { PricingModel } from '@/lib/catalog'
import { Badge } from './ui'
import './model-highlights.css'

// Exact catalog tags are display metadata only. Prices always come from the quote.
const highlights = new Map([
  ['半价', { kind: 'sale', label: 'Half price' }],
  ['推荐', { kind: 'recommended', label: 'Recommended' }],
  ['新品', { kind: 'new', label: 'New' }],
])

export function modelTags(tags = '') {
  return new Set(
    tags
      .split(/[,，]/)
      .map((tag) => tag.trim())
      .filter(Boolean),
  )
}

export function ordinaryModelTags(tags?: string) {
  return [...modelTags(tags)].filter((tag) => !highlights.has(tag))
}

export function halfPriceModels(models: PricingModel[]) {
  return new Set(
    models.filter((model) => modelTags(model.tags).has('半价')).map((model) => model.model_name),
  )
}

export function ModelHighlights(props: { tags?: string }) {
  const { t } = useTranslation()
  const tags = modelTags(props.tags)
  const items = [...highlights].filter(([tag]) => tags.has(tag))
  if (!items.length) return null
  return (
    <span className="row model-highlights">
      {items.map(([tag, item]) => (
        <Badge key={tag} data-highlight={item.kind}>
          {item.kind === 'sale' && <Percent size={12} aria-hidden />}
          {t(item.label)}
        </Badge>
      ))}
    </span>
  )
}
