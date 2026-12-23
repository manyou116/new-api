/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { ErrorState } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { api } from '@/lib/api'
import { requireServerSuccess } from '@/lib/server-error-message'

const root = '/api/admin/skills'
type Item = {
  slug: string
  live: string
  revision: number
  listed: boolean
  featured: boolean
  priority: number
}
type Draft = {
  listing: {
    name: string
    description: string
    cover: string
    category: string
    tags: string
    examples: string[]
  }
  package: {
    client: string
    requirements: string
    prompt: string
    instructions: string
    notes: string
    files: Record<string, string>
  }
  version: string
}
type State = {
  item: Item
  draft: Draft
  history: { version: string; revoked: boolean }[]
  saved: boolean
}
type Envelope<T> = { success: boolean; data: T }
const empty: State = {
  item: {
    slug: '',
    live: '',
    revision: 0,
    listed: true,
    featured: false,
    priority: 0,
  },
  draft: {
    listing: {
      name: '',
      description: '',
      category: '',
      tags: '',
      examples: [],
      cover: '',
    },
    package: {
      client: 'Codex',
      requirements: '',
      prompt: '',
      instructions: '',
      notes: '',
      files: { 'SKILL.md': '---\nname: \ndescription: \n---\n\n' },
    },
    version: '1.0.0',
  },
  history: [],
  saved: false,
}
async function read<T>(path: string) {
  return requireServerSuccess((await api.get<Envelope<T>>(path)).data).data
}

export function SkillManager() {
  const { t } = useTranslation()
  const [selected, setSelected] = useState<string>()
  const [dirty, setDirty] = useState(false)
  const [pending, setPending] = useState<string>()
  function select(next: string) {
    if (dirty) setPending(next)
    else setSelected(next)
  }
  const list = useQuery({
    queryKey: ['admin-skills'],
    queryFn: () => read<Item[]>(root),
  })
  const slug = selected ?? list.data?.[0]?.slug ?? ''
  const skill = useQuery({
    queryKey: ['admin-skill', slug],
    queryFn: () => read<State>(`${root}/${slug}`),
    enabled: !!slug,
    refetchOnWindowFocus: false,
  })
  if (list.error || skill.error) {
    return (
      <ErrorState
        title={t('Could not load or save the skill')}
        onRetry={() => {
          void list.refetch()
          if (slug) {
            void skill.refetch()
          }
        }}
      />
    )
  }
  if (list.isPending || (slug && !skill.data)) {
    return <p>{t('Loading...')}</p>
  }
  return (
    <div className='flex min-h-0 flex-col gap-5 overflow-auto pb-6'>
      <div className='flex flex-wrap items-center gap-2'>
        <NativeSelect
          aria-label={t('Skills')}
          value={slug}
          onChange={(e) => select(e.target.value)}
        >
          {!slug && <option value=''>{t('New skill')}</option>}
          {list.data?.map((s) => (
            <option key={s.slug} value={s.slug}>
              {s.slug} · {s.listed ? `v${s.live}` : t('Hidden')}
            </option>
          ))}
        </NativeSelect>
        <Button variant='outline' onClick={() => select('')}>
          + {t('New skill')}
        </Button>
        <a
          className='text-primary ms-auto text-sm hover:underline'
          href='/skills'
          target='_blank'
          rel='noreferrer'
        >
          {t('Skill marketplace')} ↗
        </a>
      </div>
      <ConfirmDialog
        open={pending !== undefined}
        title={t('Discard unsaved changes?')}
        desc={t('You have unsaved changes')}
        onOpenChange={(open) => {
          if (!open) setPending(undefined)
        }}
        handleConfirm={() => {
          setDirty(false)
          setSelected(pending)
          setPending(undefined)
        }}
      />
      <SkillEditor
        markDirty={() => setDirty(true)}
        key={`${slug}:${skill.data?.item.revision ?? 0}`}
        initial={skill.data ?? empty}
        refresh={async (next) => {
          setDirty(false)
          await list.refetch()
          if (next === slug) {
            await skill.refetch()
          } else {
            setSelected(next)
          }
        }}
      />
    </div>
  )
}

function SkillEditor({
  initial,
  markDirty,
  refresh,
}: {
  markDirty: () => void
  initial: State
  refresh: (slug: string) => Promise<void>
}) {
  const { t } = useTranslation()
  const [item, writeItem] = useState(initial.item)
  function setItem(next: Item) {
    markDirty()
    writeItem(next)
  }
  const [draft, writeDraft] = useState(initial.draft)
  function setDraft(next: Draft) {
    markDirty()
    writeDraft(next)
  }
  const [file, setFile] = useState('SKILL.md')
  const [path, setPath] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<{
    action: string
    title: string
    version: string
  }>()
  const [compare, setCompare] = useState<Draft>()
  const { listing, package: pack } = draft
  const files = pack.files
  const slugOK =
    /^[a-z0-9]+(-[a-z0-9]+)*$/.test(item.slug) && item.slug.length <= 64
  const changedPackage =
    draft.package !== initial.draft.package ||
    draft.version !== initial.draft.version
  const canPublish =
    slugOK &&
    !!listing.name.trim() &&
    !!files['SKILL.md'] &&
    /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(draft.version) &&
    !initial.history.some((v) => v.version === draft.version)
  function updatePack(fields: Partial<Draft['package']>) {
    setDraft({ ...draft, package: { ...pack, ...fields } })
  }
  function updateListing(fields: Partial<Draft['listing']>) {
    setDraft({ ...draft, listing: { ...listing, ...fields } })
  }
  async function run(job: () => Promise<void>) {
    setBusy(true)
    try {
      await job()
    } catch (e) {
      toast.error(
        e instanceof Error ? e.message : t('Could not load or save the skill')
      )
    } finally {
      setBusy(false)
      setConfirm(undefined)
    }
  }
  async function change(action: string, version = '') {
    await run(async () => {
      const payload = { ...item, draft, version }
      requireServerSuccess(
        (await api.post(`${root}/${item.slug}/${action}`, payload)).data
      )
      await refresh(item.slug)
      toast.success(t('Changes saved'))
    })
  }
  function text(
    label: string,
    value: string,
    update: (value: string) => void,
    area = false
  ) {
    const props = {
      value,
      onChange: (
        e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>
      ) => update(e.target.value),
    }
    return (
      <label className='grid min-w-0 gap-1.5 text-sm font-medium'>
        {label}
        {area ? <Textarea {...props} /> : <Input {...props} />}
      </label>
    )
  }
  const changed = [
    ...new Set([
      ...Object.keys(files),
      ...Object.keys(compare?.package.files ?? {}),
    ]),
  ].filter((k) => files[k] !== compare?.package.files[k])
  return (
    <fieldset
      disabled={busy}
      className='grid min-w-0 gap-6 xl:grid-cols-[minmax(0,1fr)_300px]'
    >
      <Tabs defaultValue='listing' className='min-w-0 gap-5'>
        <TabsList className='flex h-auto flex-wrap'>
          <TabsTrigger value='listing'>{t('Overview')}</TabsTrigger>
          <TabsTrigger value='files'>{t('Skill files')}</TabsTrigger>
          <TabsTrigger value='release'>{t('Release')}</TabsTrigger>
          <TabsTrigger value='history'>{t('Version history')}</TabsTrigger>
        </TabsList>
        <TabsContent value='listing' className='space-y-4'>
          <div className='grid gap-4 md:grid-cols-2'>
            {text(t('Name'), listing.name, (name) => updateListing({ name }))}
            <label className='grid gap-1.5 text-sm font-medium'>
              {t('Skill ID')}
              <Input
                value={item.slug}
                disabled={!!item.revision}
                placeholder='codex-image-studio'
                onChange={(e) => {
                  const slug = e.target.value
                  setItem({ ...item, slug })
                  const header = `---\nname: ${item.slug}\n`
                  if (files['SKILL.md'].startsWith(header)) {
                    updatePack({
                      files: {
                        ...files,
                        'SKILL.md': `---\nname: ${slug}\n${files[
                          'SKILL.md'
                        ].slice(header.length)}`,
                      },
                    })
                  }
                }}
              />
            </label>
            {text(t('Category'), listing.category, (category) =>
              updateListing({ category })
            )}
            {text(t('Tags'), listing.tags, (tags) => updateListing({ tags }))}
          </div>
          {text(
            t('Description'),
            listing.description,
            (description) => updateListing({ description }),
            true
          )}
          {text(t('Cover URL'), listing.cover, (cover) =>
            updateListing({ cover })
          )}
          {text(
            t('Examples (one per line)'),
            (listing.examples ?? []).join('\n'),
            (value) => updateListing({ examples: value.split('\n') }),
            true
          )}
          <div className='flex flex-wrap items-center gap-6'>
            <label className='flex items-center gap-2 text-sm'>
              <Switch
                checked={item.featured}
                onCheckedChange={(featured) => setItem({ ...item, featured })}
              />
              {t('Featured')}
            </label>
            <label className='flex items-center gap-2 text-sm'>
              <Switch
                checked={item.listed}
                onCheckedChange={(listed) => setItem({ ...item, listed })}
              />
              {t('Listed')}
            </label>
            <label className='flex items-center gap-2 text-sm'>
              {t('Priority')}
              <Input
                className='w-20'
                type='number'
                value={item.priority}
                onChange={(e) =>
                  setItem({ ...item, priority: Number(e.target.value) })
                }
              />
            </label>
          </div>
          {item.live && (
            <Button
              variant='outline'
              disabled={changedPackage}
              onClick={() => void change('listing')}
            >
              {t('Update listing')}
            </Button>
          )}
        </TabsContent>
        <TabsContent value='files' className='space-y-4'>
          <p className='text-muted-foreground text-sm'>
            {t('ZIP · 2 MB · SKILL.md')}
          </p>
          <Input
            type='file'
            accept='.zip'
            disabled={!slugOK}
            aria-label={t('Import ZIP')}
            onChange={(e) => {
              const zip = e.target.files?.[0]
              e.target.value = ''
              if (!zip) {
                return
              }
              void run(async () => {
                const res = await api.post<Envelope<Record<string, string>>>(
                  `${root}/${item.slug}/import`,
                  zip,
                  { headers: { 'Content-Type': 'application/zip' } }
                )
                updatePack({ files: requireServerSuccess(res.data).data })
                setFile('SKILL.md')
              })
            }}
          />
          <div className='flex flex-wrap gap-2'>
            <NativeSelect
              className='max-w-full'
              value={file}
              aria-label={t('Skill files')}
              onChange={(e) => setFile(e.target.value)}
            >
              {Object.keys(files).map((k) => (
                <option key={k}>{k}</option>
              ))}
            </NativeSelect>
            <Button
              variant='outline'
              disabled={file === 'SKILL.md'}
              onClick={() => {
                const next = { ...files }
                delete next[file]
                updatePack({ files: next })
                setFile('SKILL.md')
              }}
            >
              {t('Delete')}
            </Button>
          </div>
          <Textarea
            className='min-h-72 font-mono text-xs'
            value={files[file] ?? ''}
            spellCheck={false}
            aria-label={file}
            onChange={(e) =>
              updatePack({ files: { ...files, [file]: e.target.value } })
            }
          />
          <div className='flex gap-2'>
            <Input
              aria-label={t('File path')}
              placeholder='scripts/image.py'
              value={path}
              onChange={(e) => setPath(e.target.value)}
            />
            <Button
              variant='outline'
              disabled={!path || path in files}
              onClick={() => {
                updatePack({ files: { ...files, [path]: '' } })
                setFile(path)
                setPath('')
              }}
            >
              {t('Add file')}
            </Button>
          </div>
        </TabsContent>
        <TabsContent value='release' className='space-y-4'>
          {text(t('Client'), pack.client, (client) => updatePack({ client }))}
          {text(t('Requirements'), pack.requirements, (requirements) =>
            updatePack({ requirements })
          )}
          {text(
            t('Installation instructions'),
            pack.instructions,
            (instructions) => updatePack({ instructions }),
            true
          )}
          {text(
            t('Installation prompt'),
            pack.prompt,
            (prompt) => updatePack({ prompt }),
            true
          )}
          <code className='text-muted-foreground block text-xs wrap-anywhere'>
            {
              '{{skill_slug}} · {{version}} · {{install_url}} · {{download_url}}'
            }
          </code>
          {text(t('Version'), draft.version, (version) =>
            setDraft({ ...draft, version })
          )}
          {text(
            t('Release notes'),
            pack.notes,
            (notes) => updatePack({ notes }),
            true
          )}
          <p className='text-muted-foreground text-sm'>
            {t('Use a new version number for each release.')}
          </p>
        </TabsContent>
        <TabsContent value='history' className='space-y-4'>
          {(draft !== initial.draft || item !== initial.item) && (
            <p>
              {t('You have unsaved changes')} · {t('Save draft')}
            </p>
          )}
          {initial.history.map((v) => (
            <div
              key={v.version}
              className='flex flex-wrap items-center gap-2 border-b pb-3'
            >
              <strong className='me-auto text-sm'>
                v{v.version} {v.revoked && t('Revoked')}
                {item.live === v.version && ` · ${t('Current')}`}
              </strong>
              <Button
                variant='outline'
                onClick={() =>
                  void run(async () =>
                    setCompare(
                      (
                        await read<State>(
                          `${root}/${item.slug}?version=${v.version}`
                        )
                      ).draft
                    )
                  )
                }
              >
                {t('Compare')}
              </Button>
              {!v.revoked && v.version !== item.live && (
                <Button
                  variant='outline'
                  disabled={draft !== initial.draft || item !== initial.item}
                  onClick={() =>
                    setConfirm({
                      action: 'rollback',
                      version: v.version,
                      title: t('Roll back'),
                    })
                  }
                >
                  {t('Roll back')}
                </Button>
              )}
              {!v.revoked && (
                <Button
                  variant='destructive'
                  disabled={draft !== initial.draft || item !== initial.item}
                  onClick={() =>
                    setConfirm({
                      action: 'revoke',
                      version: v.version,
                      title: t('Revoke'),
                    })
                  }
                >
                  {t('Revoke')}
                </Button>
              )}
            </div>
          ))}
          {compare && (
            <div className='space-y-3'>
              <h3>
                v{compare.version} → {t('Draft')}
              </h3>
              {changed.length === 0 && <p>{t('No file changes')}</p>}
              {changed.map((k) => (
                <details key={k}>
                  <summary>{k}</summary>
                  <div className='grid gap-2 md:grid-cols-2'>
                    <pre className='max-h-80 overflow-auto bg-red-500/5 p-2 text-xs'>
                      {compare.package.files[k]}
                    </pre>
                    <pre className='max-h-80 overflow-auto bg-green-500/5 p-2 text-xs'>
                      {files[k]}
                    </pre>
                  </div>
                </details>
              ))}
              <Button
                variant='outline'
                onClick={() => {
                  setDraft({ ...draft, package: compare.package })
                  setFile('SKILL.md')
                }}
              >
                {t('Restore as draft')}
              </Button>
            </div>
          )}
        </TabsContent>
      </Tabs>
      <aside className='space-y-4'>
        <div className='bg-card overflow-hidden rounded-xl border'>
          {listing.cover &&
            (listing.cover.startsWith('https://') ||
              listing.cover === '/api/skills/art/firefly.gif') && (
              <img
                className='aspect-[1.65] w-full object-cover'
                alt=''
                referrerPolicy='no-referrer'
                src={listing.cover}
              />
            )}
          <div className='grid gap-2 p-4 wrap-anywhere'>
            <span className='text-muted-foreground text-xs'>
              {pack.client} · v{draft.version}
            </span>
            <strong className='text-lg'>
              {listing.name || t('New skill')}
            </strong>
            <p className='text-muted-foreground text-sm leading-relaxed'>
              {listing.description}
            </p>
            <small>{listing.tags}</small>
          </div>
        </div>
        <div className='flex flex-wrap gap-2'>
          <Button
            variant='outline'
            disabled={!slugOK || !listing.name.trim()}
            onClick={() => void change('draft')}
          >
            {t('Save draft')}
          </Button>
          <Button
            disabled={!canPublish}
            onClick={() =>
              setConfirm({
                action: 'publish',
                title: t('Publish'),
                version: draft.version,
              })
            }
          >
            {t('Publish')}
          </Button>
        </div>
        <p className='text-muted-foreground text-xs'>
          {(draft !== initial.draft || item !== initial.item) && (
            <span className='block'>{t('You have unsaved changes')}</span>
          )}
          {initial.saved && `${t('Draft')} · `}
          {item.live && `${t('Current')} v${item.live}`}
        </p>
      </aside>
      <ConfirmDialog
        open={!!confirm}
        onOpenChange={(open) => {
          if (!open) {
            setConfirm(undefined)
          }
        }}
        title={confirm?.title}
        desc={
          <>
            {item.slug} · v{confirm?.version}
            <p>
              {confirm?.action === 'revoke'
                ? t('This version will no longer be downloadable.')
                : t('Review the files and instructions before releasing.')}
            </p>
          </>
        }
        destructive={confirm?.action === 'revoke'}
        isLoading={busy}
        handleConfirm={() => {
          if (confirm) {
            void change(confirm.action, confirm.version)
          }
        }}
      />
    </fieldset>
  )
}
