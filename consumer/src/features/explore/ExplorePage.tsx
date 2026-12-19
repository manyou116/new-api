import { useRef, useState } from 'react'
import { ArrowUpRight, SearchX } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { formatNumber } from '@/lib/format'
import { useCatalog } from '@/lib/catalog'
import { toIntlLocale } from '@/i18n/languages'
import { modelCategory, supportsKind } from '@/components/service-picker'
import {
  Badge,
  Button,
  Checkbox,
  CopyButton,
  EmptyState,
  ErrorState,
  SearchField,
  LoadingState,
  Modal,
  PageHeader,
} from '@/components/ui'
import { ServiceGroupOptions } from '@/components/service-group-options'
import { Pagination } from '@/components/pagination'
import { ModelHighlights, modelTags, useHalfPriceModels } from '@/components/model-highlights'
import { ModelPriceSummary } from '@/components/model-price-list'
import { ModelHealth } from './ModelHealth'
import { ModelDetails } from './ModelDetails'
import './explore.css'

export default function ExplorePage() {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const catalog = useCatalog()
  const searchInput = useRef<HTMLInputElement>(null)
  const [searchSelection, setSearchSelection] = useState({ intentKey: '', value: '' })
  const search =
    searchSelection.intentKey === catalog.intentKey ? searchSelection.value : catalog.requestedModel
  const [kind, setKind] = useState<'all' | 'chat' | 'image'>('all')
  const [listing, setListing] = useState({
    intentKey: catalog.intentKey,
    group: catalog.group,
    onlyAvailable: true,
    page: 1,
  })
  // Derive a fresh list state during navigation so old filters never flash for a new group.
  const listingContextChanged =
    listing.intentKey !== catalog.intentKey || listing.group !== catalog.group
  const effectiveListing = listingContextChanged
    ? { intentKey: catalog.intentKey, group: catalog.group, onlyAvailable: true, page: 1 }
    : listing
  const { onlyAvailable, page } = effectiveListing
  function updateListing(patch: Partial<typeof effectiveListing>) {
    setListing({ ...effectiveListing, ...patch })
  }
  const [detailSelection, setDetailSelection] = useState<{
    intentKey: string
    model: string | null
  } | null>(null)
  const detailName =
    detailSelection?.intentKey === catalog.intentKey
      ? detailSelection.model
      : catalog.requestedModel
  const detail = catalog.allModels.find((model) => model.model_name === detailName)
  const available = new Set(catalog.models.map((model) => model.model_name))
  const promoted = useHalfPriceModels(catalog.accessError ? [] : catalog.models, catalog.group)
  const vendors = new Map(catalog.vendors.map((vendor) => [vendor.id, vendor.name]))
  const detailVendor = detail?.vendor_id != null ? vendors.get(detail.vendor_id) : undefined
  const term = search.trim().toLowerCase()
  const halfPriceLabel = t('Half price')
  const filtered = catalog.allModels
    .filter((model) => {
      if (onlyAvailable && !available.has(model.model_name)) return false
      if (!supportsKind(model, kind)) return false
      if (!term) return true
      const vendor = vendors.get(model.vendor_id ?? 0)
      const tags = modelTags(model.tags)
      if (promoted.has(model.model_name)) tags.add(halfPriceLabel)
      return [
        model.model_name,
        model.description,
        ...tags,
        vendor,
        ...(model.supported_endpoint_types || []),
      ]
        .join(' ')
        .toLowerCase()
        .includes(term)
    })
    .sort(
      (a, b) =>
        Number(promoted.has(b.model_name)) - Number(promoted.has(a.model_name)) ||
        a.model_name.localeCompare(b.model_name, locale, { numeric: true }),
    )
  const pageSize = 12
  const visiblePage = Math.min(page, Math.max(1, Math.ceil(filtered.length / pageSize)))
  const loading = catalog.metadataPending || (onlyAvailable && catalog.accessPending)
  let results = (
    <div className="model-catalog-grid">
      {filtered.slice((visiblePage - 1) * pageSize, visiblePage * pageSize).map((model) => {
        const isAvailable = available.has(model.model_name)
        const category = modelCategory(model)
        const isImage = category === 'image'
        const description = model.description?.trim()
        let availability = t(
          isAvailable ? 'Available in this group' : 'Not available in this group',
        )
        let price = (
          <ModelPriceSummary
            model={model.model_name}
            group={catalog.group}
            enabled={isAvailable}
            compact
          />
        )
        if (catalog.accessPending) {
          availability = t('Checking model access…')
          price = (
            <p className="price-comparison-message" role="status">
              {t('Checking model access…')}
            </p>
          )
        } else if (catalog.accessError) {
          availability = t('Could not verify model access.')
          price = (
            <div className="price-comparison-message" role="alert">
              {t('Could not verify model access.')}
              <Button variant="ghost" onClick={catalog.refetch}>
                {t('Try again')}
              </Button>
            </div>
          )
        }
        return (
          <article
            key={model.model_name}
            className="model-catalog-card"
            aria-label={model.model_name}
            data-category={category}
          >
            <div className="model-catalog-identity">
              <span className="model-emblem" aria-hidden />
              <div>
                <div className="row model-name-line">
                  <h2>
                    <Button
                      variant="ghost"
                      className="model-card-title"
                      onClick={() =>
                        setDetailSelection({
                          intentKey: catalog.intentKey,
                          model: model.model_name,
                        })
                      }
                    >
                      {model.model_name}
                    </Button>
                  </h2>
                  <ModelHighlights
                    tags={model.tags}
                    group={catalog.group}
                    model={model.model_name}
                    promoted={promoted.has(model.model_name)}
                  />
                </div>
                <span className="model-catalog-vendor">
                  {vendors.get(model.vendor_id ?? 0) || t(isImage ? 'Image creation' : 'AI model')}
                </span>
              </div>
              <span className={`model-catalog-availability ${isAvailable ? 'is-available' : ''}`}>
                {availability}
              </span>
            </div>
            {description && <p className="model-catalog-description">{description}</p>}
            {price}
            <div className="model-catalog-footer">
              <div className="model-card-health">
                {isAvailable && (
                  <ModelHealth model={model.model_name} group={catalog.group} image={isImage} />
                )}
              </div>
              <Button
                variant="ghost"
                className="model-card-open"
                aria-label={t('View model details for {{model}}', { model: model.model_name })}
                onClick={() =>
                  setDetailSelection({ intentKey: catalog.intentKey, model: model.model_name })
                }
              >
                {t('View details')}
                <ArrowUpRight size={14} aria-hidden />
              </Button>
            </div>
          </article>
        )
      })}
    </div>
  )
  if (catalog.metadataError)
    results = <ErrorState error={catalog.metadataError} retry={catalog.refetch} />
  else if (loading) results = <LoadingState />
  else if (onlyAvailable && catalog.accessError)
    results = <ErrorState error={catalog.accessError} retry={catalog.refetch} />
  else if (!filtered.length)
    results = (
      <EmptyState
        icon={SearchX}
        title={t('No models found')}
        action={
          (search || kind !== 'all') && (
            <Button
              variant="secondary"
              onClick={() => {
                setSearchSelection({ intentKey: catalog.intentKey, value: '' })
                setKind('all')
                updateListing({ page: 1 })
                searchInput.current?.focus()
              }}
            >
              {t('Clear filters')}
            </Button>
          )
        }
        description={t('Try another search or service plan.')}
      />
    )
  return (
    <div className="page-stack page-compact model-discovery">
      <PageHeader
        compact
        title={t('Models and pricing')}
        actions={
          <ServiceGroupOptions
            value={catalog.group}
            groups={catalog.groups}
            onValueChange={catalog.setGroup}
          />
        }
      />
      <div className="catalog-controls">
        <div className="catalog-toolbar">
          <SearchField
            ref={searchInput}
            label={t('Search models')}
            placeholder={t('Search models or capabilities…')}
            value={search}
            onValueChange={(value) => {
              setSearchSelection({ intentKey: catalog.intentKey, value })
              updateListing({ page: 1 })
            }}
          />
          <div className="catalog-kind-filter segmented" role="group" aria-label={t('Model type')}>
            {(['all', 'chat', 'image'] as const).map((value) => (
              <Button
                variant="ghost"
                key={value}
                aria-pressed={kind === value}
                onClick={() => {
                  setKind(value)
                  updateListing({ page: 1 })
                }}
              >
                {t({ all: 'All models', chat: 'Conversation', image: 'Image creation' }[value])}
              </Button>
            ))}
          </div>
        </div>
        <div className="catalog-results-context">
          <div role="status" aria-live="polite">
            {loading
              ? t('Checking model access…')
              : t(filtered.length === 1 ? '{{count}} model' : '{{count}} models', {
                  count: formatNumber(filtered.length, locale),
                })}
          </div>
          <span className="catalog-scope">
            {t('Prices and performance below are for the selected service group.')}
          </span>
          <label className="row catalog-available-filter">
            <Checkbox
              checked={onlyAvailable}
              onCheckedChange={(checked) => {
                updateListing({ onlyAvailable: checked, page: 1 })
              }}
            />
            {t('Only available in this group')}
          </label>
        </div>
      </div>
      {results}
      {!catalog.metadataPending &&
        !catalog.metadataError &&
        !(onlyAvailable && (catalog.accessPending || catalog.accessError)) &&
        filtered.length > pageSize && (
          <Pagination
            page={visiblePage}
            pageSize={pageSize}
            total={filtered.length}
            onPageChange={(page) => updateListing({ page })}
          />
        )}
      <Modal
        open={Boolean(detail)}
        onClose={() => setDetailSelection({ intentKey: catalog.intentKey, model: null })}
        title={detail?.model_name || t('Model details')}
        titleAction={
          detail && (
            <>
              <ModelHighlights
                tags={detail.tags}
                group={catalog.group}
                model={detail.model_name}
                promoted={promoted.has(detail.model_name)}
              />
              <CopyButton value={detail.model_name} label={t('Copy model name')} iconOnly />
              {detailVendor && <Badge>{detailVendor}</Badge>}
            </>
          )
        }
        className="model-details-modal"
      >
        {detail && (
          <ModelDetails
            key={`${catalog.intentKey}:${detail.model_name}`}
            model={detail}
            onGroupChange={(group) => {
              setDetailSelection({ intentKey: catalog.intentKey, model: detail.model_name })
              catalog.setGroup(group)
            }}
          />
        )}
      </Modal>
    </div>
  )
}
