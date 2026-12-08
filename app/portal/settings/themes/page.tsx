'use client'

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowLeftIcon, PlusIcon, PencilIcon, TrashIcon, ClipboardDocumentIcon, CheckIcon } from '@heroicons/react/24/outline'
import {
  EMPTY_DRAFT,
  THEMES,
  draftProblems,
  encodeThemeCode,
  type CustomTheme,
  type ThemeChoice,
  type ThemeDraft,
} from '@obilabs/ui-foundation'
import { ThemeCodeField, ThemeEditorFields, ThemeSwatch } from '@obilabs/ui-foundation/react'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { Badge } from '@/components/ui/Badge'
import { applyOrganizationTheme } from '@/components/ThemePicker'

/** The shared builder's draft, plus which stored theme it edits (null = new). */
type Draft = ThemeDraft & { id: string | null }

export default function ThemesSettingsPage() {
  const [themes, setThemes] = useState<CustomTheme[]>([])
  const [orgTheme, setOrgTheme] = useState<string | null>(null)
  const [canManage, setCanManage] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [code, setCode] = useState('')
  const [removing, setRemoving] = useState<CustomTheme | null>(null)
  const [copied, setCopied] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/portal/themes')
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'Failed to load themes')
      const data = await res.json()
      setThemes(data.themes)
      setOrgTheme(data.organization_theme)
      setCanManage(data.can_manage)
      setLoadError(null)
      applyOrganizationTheme(data.organization_theme, data.themes)
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'Failed to load themes')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  // The same rules the server applies on save, checked as the admin types.
  const problems = useMemo(() => (draft ? draftProblems(draft) : []), [draft])

  const send = async (url: string, method: string, body?: unknown, fallback = 'Could not save the change') => {
    setSaving(true)
    setSaveError(null)
    const res = await fetch(url, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).catch(() => null)
    setSaving(false)
    if (!res?.ok) {
      setSaveError((await res?.json().catch(() => null))?.error || fallback)
      return false
    }
    return true
  }

  const save = async () => {
    if (!draft || problems.length) return
    const body = { name: draft.name, accent: draft.accent }
    const ok = draft.id
      ? await send(`/api/portal/themes/${draft.id}`, 'PATCH', body, 'Could not save the theme')
      : await send('/api/portal/themes', 'POST', body, 'Could not save the theme')
    if (!ok) return
    setDraft(null)
    load()
  }

  const importCode = async () => {
    if (!(await send('/api/portal/themes', 'POST', { code }, 'Could not add that theme'))) return
    setImportOpen(false)
    setCode('')
    load()
  }

  const remove = async () => {
    if (!removing) return
    if (!(await send(`/api/portal/themes/${removing.id}`, 'DELETE', undefined, 'Could not remove the theme'))) return
    setRemoving(null)
    load()
  }

  const useForOrganisation = async (key: string) => {
    if (await send('/api/portal/themes/organization', 'PUT', { theme: key })) load()
  }

  const copy = async (key: string, choice: ThemeChoice) => {
    try {
      await navigator.clipboard.writeText(encodeThemeCode(choice))
      setCopied(key)
      setTimeout(() => setCopied((c) => (c === key ? null : c)), 2000)
    } catch {
      setSaveError('Your browser did not allow copying. Select the code and copy it by hand.')
    }
  }

  const row = (key: string, name: string, choice: ThemeChoice, custom: CustomTheme | null) => {
    const inUse = orgTheme === key
    return (
      <li key={key} className="flex flex-wrap items-center gap-3 px-4 py-3">
        <ThemeSwatch choice={choice} size={20} />
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2 text-sm font-medium text-slate-100">
            {name}
            {inUse && <Badge tone="brand">Organisation theme</Badge>}
          </p>
          <p className="text-xs text-slate-400">
            {custom ? custom.accent : 'Built in · same in every ObiLabs product'}
          </p>
        </div>
        {canManage && !inUse && (
          <Button variant="ghost" size="sm" leftIcon={<CheckIcon className="h-4 w-4" />} onClick={() => useForOrganisation(key)}>
            Use for the organisation
          </Button>
        )}
        <Button variant="secondary" size="sm" leftIcon={<ClipboardDocumentIcon className="h-4 w-4" />} onClick={() => copy(key, choice)}>
          {copied === key ? 'Copied' : 'Copy code'}
        </Button>
        {custom && canManage && (
          <>
            <Button
              variant="secondary"
              size="sm"
              leftIcon={<PencilIcon className="h-4 w-4" />}
              onClick={() => {
                setSaveError(null)
                setDraft({ id: custom.id, name: custom.name, accent: custom.accent })
              }}
            >
              Edit
            </Button>
            {!inUse && (
              <Button variant="danger" size="sm" leftIcon={<TrashIcon className="h-4 w-4" />} onClick={() => setRemoving(custom)}>
                Remove
              </Button>
            )}
          </>
        )}
      </li>
    )
  }

  return (
    <div className="max-w-4xl mx-auto px-4 py-6 space-y-6">
      <div>
        <Link href="/portal/settings" className="inline-flex items-center gap-1 text-sm text-slate-400 hover:text-slate-50">
          <ArrowLeftIcon className="h-4 w-4" /> Settings
        </Link>
        <h1 className="mt-2 text-2xl font-bold text-slate-50">Themes</h1>
        <p className="mt-1 text-sm text-slate-400">
          The organisation&apos;s theme sets the colour everyone sees. Each person chooses light or dark for themselves,
          from the menu under their initial. Every ObiLabs product offers the same built-in themes; to make another
          ObiLabs product match, copy a theme&apos;s code here and add it there.
        </p>
      </div>

      {loadError && <p className="rounded-lg border border-red-800 bg-red-900/30 px-4 py-3 text-sm text-red-300">{loadError}</p>}
      {saveError && !draft && !importOpen && (
        <p className="rounded-lg border border-red-800 bg-red-900/30 px-4 py-3 text-sm text-red-300">{saveError}</p>
      )}

      <section className="rounded-xl border border-slate-800 bg-slate-900">
        <h2 className="border-b border-slate-800 px-4 py-3 text-sm font-semibold text-slate-100">Built-in themes</h2>
        <ul className="divide-y divide-slate-800">{THEMES.map((t) => row(t.id, t.name, t.id, null))}</ul>
      </section>

      <section className="rounded-xl border border-slate-800 bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-4 py-3">
          <h2 className="text-sm font-semibold text-slate-100">Your organisation&apos;s themes</h2>
          {canManage && (
            <div className="flex gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setSaveError(null)
                  setImportOpen(true)
                }}
              >
                Add from a code
              </Button>
              <Button
                size="sm"
                leftIcon={<PlusIcon className="h-4 w-4" />}
                onClick={() => {
                  setSaveError(null)
                  setDraft({ ...EMPTY_DRAFT, id: null })
                }}
              >
                New theme
              </Button>
            </div>
          )}
        </div>
        {loading ? (
          <p className="px-4 py-6 text-sm text-slate-400">Loading…</p>
        ) : themes.length === 0 ? (
          <p className="px-4 py-6 text-sm text-slate-400">
            No themes of your own yet.{canManage ? ' Create one, or add one from a code copied out of another ObiLabs product.' : ''}
          </p>
        ) : (
          <ul className="divide-y divide-slate-800">{themes.map((t) => row(t.id, t.name, t, t))}</ul>
        )}
      </section>

      <Modal open={draft !== null} onClose={() => setDraft(null)} size="lg">
        <Modal.Header>
          <h2 className="text-lg font-semibold text-slate-50">{draft?.id ? 'Edit theme' : 'New theme'}</h2>
        </Modal.Header>
        <Modal.Body>
          {draft && (
            <>
              <ThemeEditorFields value={draft} onChange={(next) => setDraft({ ...next, id: draft.id })} />
              {saveError && <p className="mt-3 text-sm text-red-300">{saveError}</p>}
            </>
          )}
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={() => setDraft(null)}>
            Cancel
          </Button>
          <Button onClick={save} isLoading={saving} disabled={problems.length > 0}>
            {draft?.id ? 'Save' : 'Create theme'}
          </Button>
        </Modal.Footer>
      </Modal>

      <Modal open={importOpen} onClose={() => setImportOpen(false)}>
        <Modal.Header>
          <h2 className="text-lg font-semibold text-slate-50">Add a theme from a code</h2>
        </Modal.Header>
        <Modal.Body>
          <p className="text-sm text-slate-400">
            Paste a code copied from the Themes page of another ObiLabs product. It carries the theme&apos;s name and
            colour, nothing else.
          </p>
          <div className="mt-3">
            <ThemeCodeField value={code} onChange={setCode} />
          </div>
          {saveError && <p className="mt-2 text-sm text-red-300">{saveError}</p>}
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={() => setImportOpen(false)}>
            Cancel
          </Button>
          <Button onClick={importCode} isLoading={saving} disabled={!code.trim()}>
            Add theme
          </Button>
        </Modal.Footer>
      </Modal>

      <Modal open={removing !== null} onClose={() => setRemoving(null)} closeOnBackdrop={false}>
        <Modal.Header>
          <h2 className="text-lg font-semibold text-slate-50">Remove “{removing?.name}”?</h2>
        </Modal.Header>
        <Modal.Body>
          <p className="text-sm text-slate-300">
            It is taken off this list. Nobody sees it, because it is not the organisation&apos;s theme. You can add it
            again from its code later.
          </p>
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={() => setRemoving(null)}>
            Cancel
          </Button>
          <Button variant="danger" onClick={remove} isLoading={saving}>
            Remove theme
          </Button>
        </Modal.Footer>
      </Modal>
    </div>
  )
}
