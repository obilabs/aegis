'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import {
  ArrowLeftIcon,
  ArrowUturnLeftIcon,
  ClockIcon,
  DocumentTextIcon,
  LockClosedIcon,
  PencilIcon,
} from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'

interface PromptVersion {
  id: string
  instructions: string | null
  action: 'saved' | 'reset' | 'restored' | 'carried_over'
  restored_from: string | null
  created_by_name: string | null
  created_at: string
}

interface PromptRow {
  key: string
  name: string
  used_by: string
  description: string
  fixed: string
  default_instructions: string
  instructions: string
  customised: boolean
  default_changed: boolean
  version: PromptVersion | null
}

const MAX_LENGTH = 20000

const ACTION_LABEL: Record<PromptVersion['action'], string> = {
  saved: 'Saved',
  reset: 'Reset to our default',
  restored: 'Restored an earlier version',
  carried_over: 'Carried over from an earlier setting',
}

function when(iso: string) {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

export default function AIPromptsPage() {
  const [prompts, setPrompts] = useState<PromptRow[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/settings/ai/prompts')
      const json = await res.json()
      if (!res.ok || !json.success) throw new Error(json.error || 'Could not load the prompts')
      setPrompts(json.data)
      setLoadError(null)
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'Could not load the prompts')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  return (
    <div className="space-y-6">
      <div>
        <div className="flex items-center gap-2 text-sm text-slate-400 mb-2">
          <Link href="/portal/settings/ai" className="hover:text-brand-400 flex items-center gap-1">
            <ArrowLeftIcon className="h-4 w-4" />
            AI Configuration
          </Link>
          <span>/</span>
          <span className="text-slate-200">Prompts</span>
        </div>
        <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-3">
          <DocumentTextIcon className="h-7 w-7 text-purple-400" />
          AI Prompts
        </h1>
        <p className="text-slate-400 mt-1 max-w-3xl">
          The instructions each AI feature follows. Edit them to match how your team works. Every change is kept:
          open History to see who changed what, and restore any earlier version. Reset goes back to our default,
          and you get our improvements to it in later releases.
        </p>
      </div>

      {loading && <p className="text-slate-400">Loading…</p>}
      {loadError && (
        <div role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 p-4 text-sm text-red-300">
          {loadError}
        </div>
      )}

      <div className="grid gap-4">
        {prompts.map((p) => (
          <PromptCard key={p.key} prompt={p} onChanged={load} />
        ))}
      </div>
    </div>
  )
}

function PromptCard({ prompt, onChanged }: { prompt: PromptRow; onChanged: () => Promise<void> }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(prompt.instructions)
  const [showDefault, setShowDefault] = useState(false)
  const [history, setHistory] = useState<PromptVersion[] | null>(null)
  const [showHistory, setShowHistory] = useState(false)
  const [openVersion, setOpenVersion] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => { if (!editing) setDraft(prompt.instructions) }, [prompt.instructions, editing])

  const loadHistory = useCallback(async () => {
    const res = await fetch(`/api/settings/ai/prompts/${prompt.key}`)
    const json = await res.json()
    if (res.ok && json.success) setHistory(json.data)
    else setError(json.error || 'Could not load the history')
  }, [prompt.key])

  async function change(body: Record<string, unknown>, done: string) {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await fetch(`/api/settings/ai/prompts/${prompt.key}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, base_version_id: prompt.version?.id ?? null }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok || !json.success) {
        setError(json.error || 'The change was not saved.')
        return
      }
      setEditing(false)
      setNotice(done)
      await onChanged()
      if (showHistory) await loadHistory()
    } catch {
      setError('The change was not saved. Check your connection and try again.')
    } finally {
      setBusy(false)
    }
  }

  async function toggleHistory() {
    if (!showHistory && !history) await loadHistory()
    setShowHistory(!showHistory)
  }

  const unchanged = draft.trim() === prompt.instructions.trim()
  const tooLong = draft.length > MAX_LENGTH

  return (
    <section className="bg-slate-800 rounded-lg border border-slate-700" aria-labelledby={`prompt-${prompt.key}`}>
      <div className="p-4 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id={`prompt-${prompt.key}`} className="font-semibold text-slate-100">{prompt.name}</h2>
            {prompt.customised ? <Badge tone="purple">Edited</Badge> : <Badge tone="slate">Our default</Badge>}
            {prompt.default_changed && <Badge tone="amber">Our default has changed since this was edited</Badge>}
          </div>
          <p className="text-sm text-slate-400 mt-1">{prompt.description}</p>
          <p className="text-xs text-slate-500 mt-1">Used by: {prompt.used_by}</p>
          {prompt.version && (
            <p className="text-xs text-slate-500 mt-1">
              Last change: {ACTION_LABEL[prompt.version.action].toLowerCase()}
              {prompt.version.created_by_name ? ` by ${prompt.version.created_by_name}` : ''}, {when(prompt.version.created_at)}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!editing && (
            <Button variant="secondary" size="sm" leftIcon={<PencilIcon className="h-4 w-4" />}
              onClick={() => { setEditing(true); setNotice(null) }}>
              Edit
            </Button>
          )}
          <Button variant="ghost" size="sm" leftIcon={<ClockIcon className="h-4 w-4" />}
            aria-expanded={showHistory} onClick={toggleHistory}>
            History
          </Button>
          {prompt.customised && !editing && (
            <Button variant="ghost" size="sm" leftIcon={<ArrowUturnLeftIcon className="h-4 w-4" />} disabled={busy}
              onClick={() => change({ action: 'reset' }, 'Back on our default. Your version is still in History.')}>
              Reset to our default
            </Button>
          )}
        </div>
      </div>

      {notice && <p role="status" className="px-4 pb-3 text-sm text-emerald-300">{notice}</p>}
      {error && <p role="alert" className="px-4 pb-3 text-sm text-red-300">{error}</p>}

      {editing && (
        <div className="border-t border-slate-700 p-4 space-y-3">
          <label htmlFor={`text-${prompt.key}`} className="block text-sm font-medium text-slate-300">Instructions</label>
          <textarea
            id={`text-${prompt.key}`}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={14}
            className="w-full rounded-lg border border-slate-600 bg-slate-900 p-3 font-mono text-sm text-slate-200 focus:border-brand-500 focus:outline-none"
          />
          <p className={`text-xs ${tooLong ? 'text-red-300' : 'text-slate-500'}`}>
            {draft.length.toLocaleString()} of {MAX_LENGTH.toLocaleString()} characters
          </p>
          <div className="rounded-lg border border-slate-700 bg-slate-900/60 p-3">
            <p className="flex items-center gap-2 text-sm font-medium text-slate-300">
              <LockClosedIcon className="h-4 w-4" /> Always added by Aegis (cannot be edited)
            </p>
            <p className="text-sm text-slate-400 mt-1">{prompt.fixed}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" isLoading={busy} disabled={busy || unchanged || tooLong || !draft.trim()}
              onClick={() => change({ action: 'save', instructions: draft }, 'Saved. The AI uses this from now on.')}>
              Save
            </Button>
            <Button variant="secondary" size="sm" disabled={busy}
              onClick={() => { setEditing(false); setDraft(prompt.instructions); setError(null) }}>
              Cancel
            </Button>
            <Button variant="ghost" size="sm" aria-expanded={showDefault} onClick={() => setShowDefault(!showDefault)}>
              {showDefault ? 'Hide our default' : 'Show our default'}
            </Button>
            {showDefault && (
              <Button variant="ghost" size="sm" onClick={() => setDraft(prompt.default_instructions)}>
                Copy our default into the editor
              </Button>
            )}
          </div>
          {showDefault && (
            <pre className="whitespace-pre-wrap rounded-lg border border-slate-700 bg-slate-900/60 p-3 text-xs text-slate-400">
              {prompt.default_instructions}
            </pre>
          )}
        </div>
      )}

      {showHistory && (
        <div className="border-t border-slate-700 p-4">
          <h3 className="text-sm font-medium text-slate-300 mb-2">History</h3>
          {history === null ? (
            <p className="text-sm text-slate-400">Loading…</p>
          ) : history.length === 0 ? (
            <p className="text-sm text-slate-400">No changes yet. This prompt has always used our default.</p>
          ) : (
            <ol className="space-y-2">
              {history.map((v, i) => (
                <li key={v.id} className="rounded-lg border border-slate-700 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-sm text-slate-300">
                      {ACTION_LABEL[v.action]}
                      {v.created_by_name ? ` by ${v.created_by_name}` : ''}
                      <span className="text-slate-500">, {when(v.created_at)}</span>
                      {i === 0 && <span className="ml-2"><Badge tone="emerald">In use</Badge></span>}
                    </div>
                    <div className="flex items-center gap-2">
                      <Button variant="ghost" size="sm" aria-expanded={openVersion === v.id}
                        onClick={() => setOpenVersion(openVersion === v.id ? null : v.id)}>
                        {openVersion === v.id ? 'Hide text' : 'View text'}
                      </Button>
                      {i > 0 && (
                        <Button variant="secondary" size="sm" disabled={busy}
                          onClick={() => change({ action: 'restore', version_id: v.id }, 'Restored. The AI uses this version from now on.')}>
                          Restore
                        </Button>
                      )}
                    </div>
                  </div>
                  {openVersion === v.id && (
                    <pre className="mt-2 whitespace-pre-wrap text-xs text-slate-400">
                      {v.instructions ?? `(our default)\n\n${prompt.default_instructions}`}
                    </pre>
                  )}
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </section>
  )
}
