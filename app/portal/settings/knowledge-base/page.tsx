'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import {
  ArrowLeftIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  BookOpenIcon,
  FolderIcon,
  PencilIcon,
  PlusIcon,
  TrashIcon,
} from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { Badge } from '@/components/ui/Badge'

/**
 * Settings > Knowledge Base: the categories articles are filed under.
 *
 * Who can read an article is set on the article itself (its visibility), not
 * on the category, so this page only names, describes, orders and removes
 * categories. A category's address does not change when it is renamed.
 */

interface Category {
  id: string
  name: string
  slug: string
  description: string | null
  icon: string | null
  is_system: boolean | null
  sort_order: number
  article_count: number
  published_count: number
}

type Draft = { name: string; description: string; icon: string }
const EMPTY: Draft = { name: '', description: '', icon: '' }

export default function KnowledgeBaseSettingsPage() {
  const [categories, setCategories] = useState<Category[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [editing, setEditing] = useState<Category | null>(null)
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<Draft>(EMPTY)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')
  const [rowError, setRowError] = useState<{ id: string; message: string } | null>(null)

  const load = useCallback(async () => {
    setLoadError('')
    try {
      const res = await fetch('/api/portal/kb/categories')
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`)
      setCategories((await res.json()).categories || [])
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'Could not load categories')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const startCreate = () => {
    setEditing(null)
    setDraft(EMPTY)
    setFormError('')
    setOpen(true)
  }

  const startEdit = (c: Category) => {
    setEditing(c)
    setDraft({ name: c.name, description: c.description || '', icon: c.icon || '' })
    setFormError('')
    setOpen(true)
  }

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    setSaving(true)
    setFormError('')
    try {
      const body = { name: draft.name.trim(), description: draft.description.trim(), icon: draft.icon.trim() }
      const res = await fetch(editing ? `/api/portal/kb/categories/${editing.id}` : '/api/portal/kb/categories', {
        method: editing ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setFormError(data.error || `Could not save (HTTP ${res.status})`)
        return
      }
      setOpen(false)
      await load()
    } finally {
      setSaving(false)
    }
  }

  // Deleting: a category with articles needs a decision, made in a dialog.
  const [deleting, setDeleting] = useState<Category | null>(null)
  const [articleChoice, setArticleChoice] = useState<'move' | 'delete'>('move')
  const [moveTo, setMoveTo] = useState('')
  const [confirmText, setConfirmText] = useState('')
  const [deleteError, setDeleteError] = useState('')
  const [deleteBusy, setDeleteBusy] = useState(false)

  const startDelete = (c: Category) => {
    setRowError(null)
    setDeleting(c)
    setArticleChoice('move')
    setMoveTo('')
    setConfirmText('')
    setDeleteError('')
  }

  const others = deleting ? categories.filter((o) => o.id !== deleting.id) : []
  const hasArticles = (deleting?.article_count ?? 0) > 0
  const canDelete =
    !!deleting &&
    (!hasArticles ||
      (articleChoice === 'move' && !!moveTo) ||
      (articleChoice === 'delete' && confirmText.trim() === deleting.name))

  const confirmDelete = async () => {
    if (!deleting || !canDelete) return
    setDeleteBusy(true)
    setDeleteError('')
    try {
      const body = !hasArticles
        ? null
        : articleChoice === 'move'
          ? { articles: 'move', move_to: moveTo }
          : { articles: 'delete' }
      const res = await fetch(`/api/portal/kb/categories/${deleting.id}`, {
        method: 'DELETE',
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setDeleteError(data.error || `Could not delete (HTTP ${res.status})`)
        await load()
        return
      }
      setDeleting(null)
      await load()
    } finally {
      setDeleteBusy(false)
    }
  }

  const move = async (index: number, delta: -1 | 1) => {
    const a = categories[index]
    const b = categories[index + delta]
    if (!a || !b) return
    setRowError(null)
    // Give every row a distinct position first, then swap the two.
    const order = categories.map((c, i) => ({ id: c.id, sort_order: i + 1 }))
    order[index].sort_order = index + delta + 1
    order[index + delta].sort_order = index + 1
    for (const row of order) {
      const was = categories.find((c) => c.id === row.id)
      if (was && was.sort_order === row.sort_order) continue
      const res = await fetch(`/api/portal/kb/categories/${row.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sort_order: row.sort_order }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        setRowError({ id: a.id, message: data.error || `Could not move (HTTP ${res.status})` })
        break
      }
    }
    await load()
  }

  return (
    <div className="space-y-8">
      <div className="flex items-center gap-4">
        <Link
          href="/portal/settings"
          className="p-2 text-slate-400 hover:text-slate-200 hover:bg-slate-800 rounded-lg transition-colors"
          aria-label="Back to Settings"
        >
          <ArrowLeftIcon className="h-5 w-5" />
        </Link>
        <div>
          <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
            <BookOpenIcon className="h-7 w-7" />
            Knowledge Base Categories
          </h1>
          <p className="text-slate-400 mt-1">
            The categories articles are filed under. Who can read an article is set on the article.
          </p>
        </div>
      </div>

      <div className="bg-slate-900 rounded-xl border border-slate-800 p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold text-slate-100">Categories</h2>
          <Button leftIcon={<PlusIcon className="h-4 w-4" />} onClick={startCreate}>
            New category
          </Button>
        </div>

        {loading ? (
          <p className="text-slate-400 text-sm">Loading…</p>
        ) : loadError ? (
          <p className="text-red-400 text-sm" role="alert">
            Could not load categories: {loadError}
          </p>
        ) : categories.length === 0 ? (
          <div className="text-center py-10">
            <FolderIcon className="h-10 w-10 text-slate-600 mx-auto mb-3" />
            <p className="text-slate-300">No categories yet.</p>
            <p className="text-slate-500 text-sm mt-1">Create one to start filing articles.</p>
          </div>
        ) : (
          <ul className="divide-y divide-slate-800">
            {categories.map((c, i) => (
              <li key={c.id} className="py-3">
                <div className="flex items-center gap-3">
                  <div className="flex flex-col">
                    <button
                      type="button"
                      onClick={() => move(i, -1)}
                      disabled={i === 0}
                      className="p-0.5 text-slate-500 hover:text-slate-200 disabled:opacity-30"
                      aria-label={`Move ${c.name} up`}
                    >
                      <ArrowUpIcon className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => move(i, 1)}
                      disabled={i === categories.length - 1}
                      className="p-0.5 text-slate-500 hover:text-slate-200 disabled:opacity-30"
                      aria-label={`Move ${c.name} down`}
                    >
                      <ArrowDownIcon className="h-4 w-4" />
                    </button>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-medium text-slate-200">
                        {c.icon ? `${c.icon} ` : ''}
                        {c.name}
                      </span>
                      {c.is_system && <Badge tone="slate">Built in</Badge>}
                    </div>
                    {c.description && <p className="text-sm text-slate-400 truncate">{c.description}</p>}
                    <p className="text-xs text-slate-500 mt-0.5">
                      {c.article_count} article{c.article_count === 1 ? '' : 's'} ({c.published_count} published) ·{' '}
                      <Link href={`/portal/kb/${c.slug}`} className="hover:text-slate-300 underline">
                        /portal/kb/{c.slug}
                      </Link>
                    </p>
                  </div>
                  <Button variant="ghost" size="sm" leftIcon={<PencilIcon className="h-4 w-4" />} onClick={() => startEdit(c)}>
                    Edit
                  </Button>
                  {!c.is_system && (
                    <Button variant="ghost" size="sm" leftIcon={<TrashIcon className="h-4 w-4" />} onClick={() => startDelete(c)}>
                      Delete
                    </Button>
                  )}
                </div>
                {rowError?.id === c.id && (
                  <p className="text-sm text-red-400 mt-2" role="alert">
                    {rowError.message}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <p className="text-sm text-slate-500">
        Deleting a category with articles in it asks whether to move them to another category or delete them. Built-in
        categories hold what Aegis installs and cannot be deleted. See{' '}
        <Link href="/portal/kb/aegis-admin-guide/aegis-kb-categories" className="underline hover:text-slate-300">
          Managing knowledge base categories
        </Link>
        .
      </p>

      <Modal open={!!deleting} onClose={() => setDeleting(null)} size="md">
        <Modal.Header>Delete “{deleting?.name}”</Modal.Header>
        <Modal.Body>
          {!hasArticles ? (
            <p className="text-sm text-slate-300">This category has no articles. It will be removed.</p>
          ) : (
            <div className="space-y-4">
              <p className="text-sm text-slate-300">
                This category has {deleting?.article_count} article{deleting?.article_count === 1 ? '' : 's'}. What
                should happen to {deleting?.article_count === 1 ? 'it' : 'them'}?
              </p>
              <label className="flex items-start gap-2 text-sm text-slate-200">
                <input
                  type="radio"
                  name="article-choice"
                  checked={articleChoice === 'move'}
                  onChange={() => setArticleChoice('move')}
                  disabled={others.length === 0}
                  className="mt-1"
                />
                <span className="flex-1">
                  Move them to
                  <select
                    value={moveTo}
                    onChange={(e) => {
                      setMoveTo(e.target.value)
                      setArticleChoice('move')
                    }}
                    disabled={others.length === 0}
                    aria-label="Category to move the articles to"
                    className="ml-2 px-2 py-1 bg-slate-800 border border-slate-700 rounded text-slate-200"
                  >
                    <option value="">Choose a category…</option>
                    {others.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name}
                      </option>
                    ))}
                  </select>
                  {others.length === 0 && (
                    <span className="block text-xs text-slate-500 mt-1">There is no other category to move them to.</span>
                  )}
                </span>
              </label>
              <label className="flex items-start gap-2 text-sm text-slate-200">
                <input
                  type="radio"
                  name="article-choice"
                  checked={articleChoice === 'delete'}
                  onChange={() => setArticleChoice('delete')}
                  className="mt-1"
                />
                <span>Delete them too</span>
              </label>
              {articleChoice === 'delete' && (
                <div>
                  <label htmlFor="cat-confirm" className="block text-sm text-red-300 mb-1">
                    The articles will no longer appear anywhere. Type the category name to confirm.
                  </label>
                  <input
                    id="cat-confirm"
                    value={confirmText}
                    onChange={(e) => setConfirmText(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-slate-800 border border-slate-700 rounded-lg text-slate-200"
                  />
                </div>
              )}
            </div>
          )}
          {deleteError && (
            <p className="text-sm text-red-400 mt-3" role="alert">
              {deleteError}
            </p>
          )}
        </Modal.Body>
        <Modal.Footer>
          <Button type="button" variant="secondary" onClick={() => setDeleting(null)}>
            Cancel
          </Button>
          <Button type="button" variant="danger" onClick={confirmDelete} disabled={!canDelete} isLoading={deleteBusy}>
            Delete category
          </Button>
        </Modal.Footer>
      </Modal>

      <Modal open={open} onClose={() => setOpen(false)} size="md">
        <form onSubmit={save}>
          <Modal.Header>{editing ? 'Edit category' : 'New category'}</Modal.Header>
          <Modal.Body>
            <div className="space-y-4">
              <div>
                <label htmlFor="cat-name" className="block text-sm font-medium text-slate-300 mb-1">
                  Name
                </label>
                <input
                  id="cat-name"
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  maxLength={100}
                  required
                  className="w-full px-3 py-2 text-sm bg-slate-800 border border-slate-700 rounded-lg text-slate-200"
                />
                {editing && (
                  <p className="text-xs text-slate-500 mt-1">Renaming keeps the address /portal/kb/{editing.slug}.</p>
                )}
              </div>
              <div>
                <label htmlFor="cat-desc" className="block text-sm font-medium text-slate-300 mb-1">
                  Description
                </label>
                <textarea
                  id="cat-desc"
                  value={draft.description}
                  onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                  maxLength={500}
                  rows={3}
                  className="w-full px-3 py-2 text-sm bg-slate-800 border border-slate-700 rounded-lg text-slate-200"
                />
              </div>
              <div>
                <label htmlFor="cat-icon" className="block text-sm font-medium text-slate-300 mb-1">
                  Icon (optional, one emoji)
                </label>
                <input
                  id="cat-icon"
                  value={draft.icon}
                  onChange={(e) => setDraft({ ...draft, icon: e.target.value })}
                  maxLength={8}
                  className="w-24 px-3 py-2 text-sm bg-slate-800 border border-slate-700 rounded-lg text-slate-200"
                />
              </div>
              {formError && (
                <p className="text-sm text-red-400" role="alert">
                  {formError}
                </p>
              )}
            </div>
          </Modal.Body>
          <Modal.Footer>
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" isLoading={saving}>
              {editing ? 'Save' : 'Create'}
            </Button>
          </Modal.Footer>
        </form>
      </Modal>
    </div>
  )
}
