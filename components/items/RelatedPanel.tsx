'use client'

/**
 * Related items: everything one item is linked to, grouped by type, from
 * /api/v1/items/[type]/[id]/related. A link is stored once and shows on
 * both items. Links to items the viewer cannot open are only counted. Staff
 * with edit rights on both items add and remove links here; every change is
 * audited by the database.
 *
 * `useRelated` is the same data for other screens (the credential's "Used on",
 * the delete confirmations), so the count is computed in one place.
 */
import { errorMessage } from '@/lib/api-client'
import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import { Modal } from '@/components/ui/Modal'
import { ITEM_TYPE_LABELS, linkRoleLabel, type ItemType, type RelatedAddableType } from '@/lib/item-types'
import { api } from '@/lib/api-client'

export interface RelatedLink { id: string; role: string | null; roleLabel: string | null; note: string | null }
export interface RelatedEntry {
  type: ItemType
  id: string
  name: string
  url: string | null
  former: boolean
  canEdit: boolean
  links: RelatedLink[]
}
export interface RelatedGroup { type: ItemType; label: string; count: number; items: RelatedEntry[] }
export interface RelatedData {
  item: { type: ItemType; id: string; name: string; url: string | null }
  groups: RelatedGroup[]
  hidden: number
  total: number
  canEdit: boolean
  addTypes: { type: RelatedAddableType; roles: string[] }[]
}

/** Load an item's related items. `reload` fetches again. */
export function useRelated(itemType: ItemType, itemId: string | null | undefined, enabled = true) {
  const [data, setData] = useState<RelatedData | null>(null)
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState(false)
  const base = itemId ? `/api/v1/items/${itemType}/${itemId}/related` : null

  const reload = useCallback(async () => {
    if (!base) return
    setError('')
    const res = await fetch(base).catch(() => null)
    const json = res ? await res.json().catch(() => ({})) : {}
    if (!res || !res.ok) {
      setError(errorMessage(json, 'Could not load related items'))
      setData(null)
    } else {
      setData(json.data as RelatedData)
    }
    setLoaded(true)
  }, [base])

  useEffect(() => {
    if (!enabled) return
    setLoaded(false)
    reload()
  }, [reload, enabled])

  return { data, error, loaded, reload, base }
}

export const hiddenText = (n: number) =>
  `${n} related item${n === 1 ? '' : 's'} you cannot open`

function EntryName({ entry }: { entry: { name: string; url: string | null; former: boolean; type: ItemType } }) {
  return (
    <>
      {entry.url ? (
        <Link href={entry.url} className="text-slate-200 hover:text-brand-400">{entry.name}</Link>
      ) : (
        <span className="text-slate-300">{entry.name}</span>
      )}
      {entry.former && <span className="text-slate-500 ml-1">{entry.type === 'contact' ? '(former)' : '(removed)'}</span>}
    </>
  )
}

/**
 * A short list of what an item is linked to, for confirmations (delete,
 * archive, change password). Shows nothing while loading or when unlinked
 * unless `showEmpty`.
 */
export function LinkedItemsSummary({
  itemType,
  itemId,
  heading,
  showEmpty = false,
  emptyText = 'Not linked to any other item.',
}: {
  itemType: ItemType
  itemId: string
  heading: (total: number) => string
  showEmpty?: boolean
  emptyText?: string
}) {
  const { data, error, loaded } = useRelated(itemType, itemId)
  if (!loaded) return <p className="text-sm text-slate-500">Checking what it is linked to…</p>
  if (error || !data) return <p className="text-sm text-amber-300">Could not check what this is linked to.</p>
  if (data.total === 0 && !showEmpty) return null
  return (
    <div data-testid="linked-items-summary" className="text-sm">
      <p className="font-medium text-slate-300">{heading(data.total)}</p>
      {data.total === 0 && <p className="text-slate-500 mt-1">{emptyText}</p>}
      {data.groups.length > 0 && (
        <ul className="mt-1 space-y-1">
          {data.groups.flatMap(g => g.items.map(e => (
            <li key={`${e.type}-${e.id}`}>
              <EntryName entry={e} />
              <span className="text-slate-500"> · {ITEM_TYPE_LABELS[e.type].one.toLowerCase()}</span>
            </li>
          )))}
        </ul>
      )}
      {data.hidden > 0 && <p className="text-slate-400 mt-1">{hiddenText(data.hidden)}</p>}
    </div>
  )
}

const fieldClass =
  'w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-sm text-slate-200 focus:border-brand-500 focus:ring-1 focus:ring-brand-500 outline-none'

interface SearchHit { id: string; name: string; subtitle?: string }

function AddLinkModal({
  open,
  onClose,
  data,
  base,
  onAdded,
}: {
  open: boolean
  onClose: () => void
  data: RelatedData
  base: string
  onAdded: () => void
}) {
  const [type, setType] = useState<RelatedAddableType | ''>('')
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<SearchHit[]>([])
  const [searching, setSearching] = useState(false)
  const [picked, setPicked] = useState<SearchHit | null>(null)
  const [role, setRole] = useState('')
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    setType(data.addTypes[0]?.type ?? '')
    setQ(''); setHits([]); setPicked(null); setRole(''); setNote(''); setError('')
  }, [open, data.addTypes])

  // Search by name with the shared entity search, leaving out what is already linked.
  useEffect(() => {
    if (!open || !type) return
    const linked = data.groups.find(g => g.type === type)?.items.map(i => i.id) ?? []
    if (type === data.item.type) linked.push(data.item.id)
    const params = new URLSearchParams({ type, q, limit: '20' })
    if (linked.length) params.set('exclude', linked.join(','))
    setSearching(true)
    const t = setTimeout(async () => {
      const json = await api<{ entities?: SearchHit[] }>(`/api/v1/search?${params}`).catch(() => ({} as { entities?: SearchHit[] }))
      setHits(json.entities || [])
      setSearching(false)
    }, 250)
    return () => clearTimeout(t)
  }, [open, type, q, data])

  const roles = data.addTypes.find(t => t.type === type)?.roles ?? []

  async function save() {
    if (!type || !picked) return
    setSaving(true)
    setError('')
    const res = await fetch(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, id: picked.id, role: role || null, note }),
    })
    const json = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) { setError(errorMessage(json, 'That did not save')); return }
    if (json.data?.added === false) { setError('Those two items are already linked that way.'); return }
    onAdded()
    onClose()
  }

  return (
    <Modal open={open} onClose={onClose} size="md">
      <Modal.Header>
        <h2 className="text-lg font-semibold text-slate-100">Link to {data.item.name}</h2>
      </Modal.Header>
      <Modal.Body className="space-y-4">
        <div>
          <label htmlFor="related-type" className="block text-sm font-medium text-slate-300 mb-1">Type</label>
          <select
            id="related-type"
            className={fieldClass}
            value={type}
            onChange={e => { setType(e.target.value as RelatedAddableType); setPicked(null); setRole('') }}
          >
            {data.addTypes.map(t => <option key={t.type} value={t.type}>{ITEM_TYPE_LABELS[t.type].one}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="related-search" className="block text-sm font-medium text-slate-300 mb-1">Search by name</label>
          <input
            id="related-search"
            className={fieldClass}
            value={q}
            placeholder="Type part of the name"
            onChange={e => { setQ(e.target.value); setPicked(null) }}
          />
          <ul className="mt-2 max-h-56 overflow-y-auto divide-y divide-slate-700 border border-slate-700 rounded-lg" aria-label="Search results">
            {searching && hits.length === 0 && <li className="p-2 text-sm text-slate-500">Searching…</li>}
            {!searching && hits.length === 0 && <li className="p-2 text-sm text-slate-500">Nothing found</li>}
            {hits.map(h => (
              <li key={h.id} className={picked?.id === h.id ? 'bg-slate-700/60' : ''}>
                <Button
                  variant="ghost"
                  size="sm"
                  className="w-full justify-start"
                  onClick={() => setPicked(h)}
                  aria-pressed={picked?.id === h.id}
                >
                  {h.name}{h.subtitle ? <span className="text-slate-500 ml-2">{h.subtitle}</span> : null}
                </Button>
              </li>
            ))}
          </ul>
        </div>
        {roles.length > 0 && (
          <div>
            <label htmlFor="related-role" className="block text-sm font-medium text-slate-300 mb-1">Role (optional)</label>
            <select id="related-role" className={fieldClass} value={role} onChange={e => setRole(e.target.value)}>
              <option value="">No role</option>
              {roles.map(r => <option key={r} value={r}>{linkRoleLabel(r)}</option>)}
            </select>
          </div>
        )}
        <div>
          <label htmlFor="related-note" className="block text-sm font-medium text-slate-300 mb-1">Note (optional)</label>
          <input id="related-note" className={fieldClass} value={note} maxLength={1000} onChange={e => setNote(e.target.value)} />
        </div>
        {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button isLoading={saving} disabled={!picked} onClick={save}>
          {picked ? `Link ${picked.name}` : 'Link'}
        </Button>
      </Modal.Footer>
    </Modal>
  )
}

export function RelatedPanel({
  itemType,
  itemId,
  title = 'Related',
}: {
  itemType: ItemType
  itemId: string
  title?: string
}) {
  const { data, error, loaded, reload, base } = useRelated(itemType, itemId)
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<{ entry: RelatedEntry; link: RelatedLink } | null>(null)
  const [busy, setBusy] = useState(false)
  const [removeError, setRemoveError] = useState('')

  async function remove() {
    if (!removing || !base) return
    setBusy(true)
    setRemoveError('')
    const res = await fetch(base, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: removing.entry.type, id: removing.entry.id, role: removing.link.role }),
    })
    const json = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setRemoveError(errorMessage(json, 'That did not remove')); return }
    setRemoving(null)
    reload()
  }

  const headingId = `related-${itemType}-${itemId}`
  return (
    <section className="bg-slate-800 rounded-lg border border-slate-700" aria-labelledby={headingId} data-testid="related-panel">
      <div className="p-4 border-b border-slate-700 flex items-center justify-between gap-2">
        <h2 id={headingId} className="text-lg font-semibold text-slate-100">
          {title}{data ? ` (${data.total})` : ''}
        </h2>
        {data && data.addTypes.length > 0 && (
          <Button variant="secondary" size="sm" onClick={() => setAdding(true)}>Add link</Button>
        )}
      </div>
      <div className="p-4 space-y-4">
        {!loaded && <p className="text-sm text-slate-500">Loading...</p>}
        {loaded && error && <p role="alert" className="text-sm text-red-400">{error}</p>}
        {data && data.total === 0 && <p className="text-sm text-slate-500">Not linked to anything yet.</p>}
        {data?.groups.map(g => (
          <div key={g.type}>
            <h3 className="text-xs text-slate-500 uppercase tracking-wider">{g.label} ({g.count})</h3>
            <ul className="mt-1 space-y-1">
              {g.items.map(e => (
                <li key={e.id} className="text-sm">
                  {e.links.map((l, i) => (
                    <div key={l.id} className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        {i === 0 ? <EntryName entry={e} /> : <span className="text-slate-500 pl-4">and</span>}
                        {l.roleLabel && <span className="ml-2"><Badge tone="slate">{l.roleLabel}</Badge></span>}
                        {l.note && <span className="text-slate-400 ml-2">{l.note}</span>}
                      </div>
                      {data.canEdit && e.canEdit && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => { setRemoveError(''); setRemoving({ entry: e, link: l }) }}
                          aria-label={`Remove link to ${e.name}${l.roleLabel ? ` (${l.roleLabel})` : ''}`}
                        >
                          Remove
                        </Button>
                      )}
                    </div>
                  ))}
                </li>
              ))}
            </ul>
          </div>
        ))}
        {data && data.hidden > 0 && (
          <p className="text-sm text-slate-400" data-testid="related-hidden">{hiddenText(data.hidden)}</p>
        )}
      </div>

      {data && base && (
        <AddLinkModal open={adding} onClose={() => setAdding(false)} data={data} base={base} onAdded={reload} />
      )}

      <Modal open={!!removing} onClose={() => setRemoving(null)} size="sm">
        <Modal.Header>
          <h2 className="text-lg font-semibold text-slate-100">Remove link?</h2>
        </Modal.Header>
        <Modal.Body className="space-y-2">
          <p className="text-sm text-slate-300">
            {data?.item.name} will no longer be linked to {removing?.entry.name}
            {removing?.link.roleLabel ? ` (${removing.link.roleLabel})` : ''}. The link goes from both items; neither item is changed.
          </p>
          {removeError && <p role="alert" className="text-sm text-red-400">{removeError}</p>}
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={() => setRemoving(null)}>Cancel</Button>
          <Button variant="danger" isLoading={busy} onClick={remove}>Remove link</Button>
        </Modal.Footer>
      </Modal>
    </section>
  )
}
