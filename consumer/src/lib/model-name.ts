import type { PricingModel } from './catalog'

export function modelLabel(model: PricingModel) {
  return model.display_name || model.model_name
}

export function modelOption(model: PricingModel) {
  const label = modelLabel(model)
  const id = model.model_name
  return { value: id, label, description: label === id ? undefined : id }
}

/** Keep unknown model IDs intact, including private aliases and provider suffixes. */
export function historicalModelName(id: string): string {
  const image = /^gpt-image-(\d+(?:\.\d+)?)$/.exec(id)
  if (image) return `GPT Image ${image[1]}`
  const gpt = /^gpt-(\d+(?:\.\d+)*)(?:-(sol|luna|terra|astra))?$/.exec(id)
  if (!gpt) return id || '—'
  const variant = gpt[2]
  return `GPT-${gpt[1]}${variant ? ' ' + variant[0]!.toUpperCase() + variant.slice(1) : ''}`
}
