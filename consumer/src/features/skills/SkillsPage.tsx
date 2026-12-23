import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useParams } from '@tanstack/react-router'
import {
  ArrowLeft,
  ArrowUpRight,
  BadgeCheck,
  Download,
  Expand,
  Layers,
  ScanLine,
  Sparkles,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  Button,
  Card,
  CopyButton,
  EmptyState,
  ErrorState,
  LoadingState,
  Modal,
  PageHeader,
  SearchField,
  Select,
} from '@/components/ui'
import { request } from '@/lib/api'
import { useSession } from '@/lib/session'
import './skills.css'

type Skill = {
  slug: string
  client: string
  version: string
  prompt: string
  sha256: string
  requirements: string
  featured: boolean
  listing: {
    name: string
    description: string
    category: string
    tags: string
    cover: string
    examples: string[] | null
  }
}
type Detail = { skill: Skill; history: { version: string; notes: string }[] }

function SkillCard({
  skill,
  history,
  showExamples,
}: {
  skill: Skill
  history?: Detail['history']
  showExamples: boolean
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const { slug, listing, version, client } = skill
  const base = window.location.origin + '/api/skills/' + slug + '/releases/' + version
  const verifiedInstall = t(
    'Read {{url}} and inspect the package before installing {{slug}} v{{version}}. Verify the ZIP against SHA-256 {{digest}}. Ask before replacing files. Preserve local settings. Never request keys in chat or make paid calls during setup.',
    { url: base + '/install', slug, version, digest: skill.sha256 },
  )
  const variables: Record<string, string> = {
    skill_slug: slug,
    version,
    install_url: base + '/install',
    download_url: base + '/download',
  }
  const extra = skill.prompt?.replace(
    /\{\{(skill_slug|version|install_url|download_url)\}\}/g,
    (_, key: string) => variables[key],
  )
  const install = [verifiedInstall, extra].filter(Boolean).join('\n')
  const examples = listing.examples || []
  return (
    <>
      <Card className="skill-feature-card">
        <div className="skill-art-wrap">
          {listing.cover ? (
            <>
              <img src={listing.cover} referrerPolicy="no-referrer" alt={listing.name} />
              <Button
                variant="ghost"
                className="skill-expand"
                onClick={() => setOpen(true)}
                aria-label={t('Preview')}
              >
                <Expand size={16} />
              </Button>
            </>
          ) : (
            <div className="skill-landscape" aria-hidden="true" />
          )}
          <span className="skill-art-caption">
            {client}　/　v{version}
          </span>
        </div>
        <div className="skill-feature-copy">
          <div className="skill-kicker">
            {skill.featured ? <BadgeCheck size={16} /> : <Layers size={16} />}
            {skill.featured ? t('Featured') : listing.category || client}
            {skill.featured && listing.category && <span> · {listing.category}</span>}
          </div>
          <h2>{listing.name}</h2>
          <p>{listing.description}</p>
          <div className="skill-capabilities">
            {listing.tags
              .split(/[,，]/)
              .filter(Boolean)
              .map((tag, i) => (
                <span key={i}>{tag.trim()}</span>
              ))}
          </div>
          <div className="skill-actions">
            <CopyButton
              variant="primary"
              value={install}
              label={t('Copy installation prompt')}
              onCopied={() => setCopied(true)}
            />
            {history ? (
              <a className="button button-secondary" href={base + '/download'}>
                <Download size={16} />
                ZIP
              </a>
            ) : (
              <Link className="button button-secondary" to="/skills/$slug" params={{ slug }}>
                {t('View details')}
                <ArrowUpRight size={15} />
              </Link>
            )}
          </div>
          {copied ? (
            <div role="status">
              {t('Paste into {{client}} to install.', { client })}{' '}
              <Link to="/keys">{t('API keys')} ↗</Link>
            </div>
          ) : (
            <small>{skill.requirements}</small>
          )}
        </div>
      </Card>
      {history && (
        <Card className="skill-details">
          <div className="row">
            <h3>{t('Installation')}</h3>
            <CopyButton
              value={t('Back up the installed version before upgrading.') + ' ' + install}
              label={t('Copy upgrade prompt')}
            />
          </div>
          <p>
            {t('Paste into {{client}} to install.', { client })} {skill.requirements}
          </p>
          <details>
            <summary>{t('Installation prompt')}</summary>
            <code>{install}</code>
            <a href={base + '/manifest'} target="_blank" rel="noreferrer">
              manifest.json ↗
            </a>
          </details>
          <details>
            <summary>{t('Version history')}</summary>
            {history.map((v) => (
              <p key={v.version}>
                <strong>v{v.version}</strong>　{v.notes}
              </p>
            ))}
          </details>
        </Card>
      )}
      {showExamples && examples.length > 0 && (
        <section>
          <h3>{t('After installation, try saying')}</h3>
          <div className="skill-examples">
            {examples.map((example, i) => {
              const Icon = [Sparkles, ScanLine, Layers][i % 3]!
              return (
                <Card key={i} className="skill-example-card">
                  <div className="row">
                    <Icon size={19} />
                    <CopyButton
                      iconOnly
                      label={t('Copy prompt')}
                      value={'$' + slug + ' ' + example}
                    />
                  </div>
                  <p>{example}</p>
                </Card>
              )
            })}
          </div>
        </section>
      )}
      <Modal open={open} title={listing.name} onClose={() => setOpen(false)}>
        {open && (
          <img
            alt={listing.name}
            className="skill-preview"
            src={listing.cover}
            referrerPolicy="no-referrer"
          />
        )}
      </Modal>
    </>
  )
}

export default function SkillsPage() {
  const { t } = useTranslation()
  const { user } = useSession()
  const { slug } = useParams({ strict: false })
  const [search, setSearch] = useState('')
  const [client, setClient] = useState('')
  const [category, setCategory] = useState('')
  const q = useQuery({
    queryKey: ['skill-market', slug],
    queryFn: async ({ signal }) => {
      if (slug) {
        const detail = await request<Detail>('/api/skills/' + encodeURIComponent(slug), { signal })
        return { items: [detail.skill], history: detail.history }
      }
      return { items: await request<Skill[]>('/api/skills', { signal }), history: undefined }
    },
    staleTime: 0,
    retry: false,
  })
  const items = q.data?.items || []
  const filters = items.length > 2
  const clients = items.map((s) => s.client)
  const categories = items.map((s) => s.listing.category)
  const visible = items.filter(
    (s) =>
      !filters ||
      ((!client || s.client === client) &&
        (!category || s.listing.category === category) &&
        [s.listing.name, s.listing.description, s.listing.tags, s.client, s.slug]
          .join(' ')
          .toLowerCase()
          .includes(search.trim().toLowerCase())),
  )
  const spotlight = visible.length === 1 || (visible.length >= 3 && visible[0].featured)
  const choices = (values: string[], label: string) => [
    { value: '', label },
    ...Array.from(new Set(values.filter(Boolean)), (value) => ({ value, label: value })),
  ]
  return (
    <div className="page-stack skills-page">
      {slug ? (
        <Link className="row" to="/skills">
          <ArrowLeft size={16} />
          {t('Skill marketplace')}
        </Link>
      ) : (
        <PageHeader
          title={t('Skill marketplace')}
          actions={
            user?.role === 100 ? (
              <a className="button button-secondary" href="/system-settings/content/skills">
                {t('Manage skills')}
                <ArrowUpRight size={15} />
              </a>
            ) : undefined
          }
        />
      )}
      {filters && (
        <div className="row skill-filters">
          <SearchField label={t('Search skills')} value={search} onValueChange={setSearch} />
          {new Set(clients).size > 1 && (
            <Select
              aria-label={t('All clients')}
              options={choices(clients, t('All clients'))}
              value={client}
              onValueChange={setClient}
            />
          )}
          {new Set(categories.filter(Boolean)).size > 1 && (
            <Select
              aria-label={t('All categories')}
              options={choices(categories, t('All categories'))}
              value={category}
              onValueChange={setCategory}
            />
          )}
        </div>
      )}
      {q.isPending ? (
        <LoadingState />
      ) : q.error ? (
        <ErrorState error={q.error} retry={() => void q.refetch()} />
      ) : visible.length === 0 ? (
        <EmptyState title={t('No skills found')} />
      ) : (
        <div
          className="skill-grid"
          data-layout={visible.length - Number(spotlight) === 2 ? 'pair' : undefined}
        >
          {visible.map((skill, index) => (
            <div
              className={spotlight && index === 0 ? 'skill-spotlight' : 'skill-tile'}
              key={skill.slug + skill.version}
            >
              <SkillCard
                skill={skill}
                history={q.data?.history}
                showExamples={visible.length === 1}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
