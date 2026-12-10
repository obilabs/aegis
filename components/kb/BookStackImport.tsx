'use client'

import { useCallback, useEffect, useState } from 'react'
import { ArrowDownTrayIcon, CheckCircleIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'

/**
 * Settings > Knowledge Base: bring a BookStack knowledge base into Aegis
 * through its API. See lib/bookstack-import.ts for how shelves, books,
 * chapters and pages map onto categories and articles.
 */

interface Run {
  id: string
  source_url: string
  source_version: string | null
  visibility: string
  status: 'running' | 'done' | 'failed'
  counts: Partial<Record<string, number>>
  problems: string[]
  error: string | null
  started_at: string
  finished_at: string | null
  started_by_name: string | null
}

interface Check { version: string | null; pages: number; books: number; shelves: number }

const inputClass =
  'w-full rounded-lg bg-slate-800 border border-slate-700 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-brand-500'

function summary(c: Run['counts']): string {
  const n = (k: string) => c[k] ?? 0
  const parts = [
    `${n('articles_created')} articles added`,
    n('articles_updated') ? `${n('articles_updated')} updated` : '',
    n('articles_unchanged') ? `${n('articles_unchanged')} unchanged` : '',
    n('articles_edited_here') ? `${n('articles_edited_here')} kept as edited here` : '',
    `${n('categories_created')} categories added`,
    `${n('images')} images`,
  ]
  return parts.filter(Boolean).join(' · ')
}

export function BookStackImport() {
  const [url, setUrl] = useState('')
  const [tokenId, setTokenId] = useState('')
  const [tokenSecret, setTokenSecret] = useState('')
  const [visibility, setVisibility] = useState('internal')
  const [check, setCheck] = useState<Check | null>(null)
  const [runs, setRuns] = useState<Run[]>([])
  const [busy, setBusy] = useState<'check' | 'import' | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/kb/import/bookstack')
    if (res.ok) setRuns((await res.json()).runs)
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const running = runs.some((r) => r.status === 'running')
  useEffect(() => {
    if (!running) return
    const t = setInterval(load, 3000)
    return () => clearInterval(t)
  }, [running, load])

  const send = async (checkOnly: boolean) => {
    setBusy(checkOnly ? 'check' : 'import')
    setError(null)
    try {
      const res = await fetch('/api/admin/kb/import/bookstack', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, token_id: tokenId, token_secret: tokenSecret, visibility, check_only: checkOnly }),
      })
      const body = await res.json()
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`)
      setCheck(body)
      if (!checkOnly) {
        setTokenSecret('')
        await load()
      }
    } catch (err) {
      setCheck(null)
      setError(err instanceof Error ? err.message : 'failed')
    } finally {
      setBusy(null)
    }
  }

  const ready = url.trim() && tokenId.trim() && tokenSecret.trim()

  return (
    <div className="bg-slate-900 rounded-xl border border-slate-800 p-6" data-testid="kb-import-bookstack">
      <h2 className="text-lg font-semibold text-slate-100 mb-1">Import from BookStack</h2>
      <p className="text-sm text-slate-400 mb-4">
        Copies shelves, books and chapters as categories and pages as articles, with their images. BookStack is only
        read, never changed. The token is used for this import and not saved. Running it again adds new pages and
        updates changed ones, but never overwrites an article edited here. Needs BookStack v22.11 or later.
      </p>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="sm:col-span-2 text-sm text-slate-300">
          BookStack address
          <input className={inputClass} value={url} onChange={(e) => { setUrl(e.target.value); setCheck(null) }}
            placeholder="https://docs.example.com" autoComplete="off" />
        </label>
        <label className="text-sm text-slate-300">
          API token ID
          <input className={inputClass} value={tokenId} onChange={(e) => { setTokenId(e.target.value); setCheck(null) }}
            autoComplete="off" />
        </label>
        <label className="text-sm text-slate-300">
          API token secret
          <input className={inputClass} type="password" value={tokenSecret}
            onChange={(e) => { setTokenSecret(e.target.value); setCheck(null) }} autoComplete="new-password" />
        </label>
        <label className="text-sm text-slate-300">
          Who can read the imported articles
          <select className={inputClass} value={visibility} onChange={(e) => setVisibility(e.target.value)}>
            <option value="internal">Staff only</option>
            <option value="authenticated">Anyone signed in</option>
            <option value="public">Everyone, including the public site</option>
          </select>
        </label>
      </div>

      {error && <p className="text-red-400 text-sm mt-3" role="alert">{error}</p>}
      {check && (
        <p className="text-sm text-emerald-400 mt-3 flex items-center gap-1.5" role="status">
          <CheckCircleIcon className="h-4 w-4" />
          Connected{check.version ? ` to BookStack v${check.version}` : ''}: {check.shelves} shelves, {check.books} books,{' '}
          {check.pages} pages.
        </p>
      )}

      <div className="flex flex-wrap gap-2 mt-4">
        <Button variant="secondary" size="sm" disabled={!ready || busy !== null} isLoading={busy === 'check'}
          onClick={() => send(true)}>
          Check connection
        </Button>
        <Button size="sm" leftIcon={<ArrowDownTrayIcon className="h-4 w-4" />} disabled={!ready || busy !== null || running}
          isLoading={busy === 'import'} onClick={() => send(false)}>
          Import
        </Button>
      </div>

      {runs.length > 0 && (
        <div className="mt-6">
          <h3 className="text-sm font-medium text-slate-300 mb-2">Imports</h3>
          <ul className="divide-y divide-slate-800" data-testid="kb-import-runs">
            {runs.map((r) => (
              <li key={r.id} className="py-3">
                <div className="flex flex-wrap items-center gap-2">
                  {r.status === 'running' && <Badge tone="blue">Running</Badge>}
                  {r.status === 'done' && <Badge tone="emerald">Done</Badge>}
                  {r.status === 'failed' && <Badge tone="red">Failed</Badge>}
                  <span className="text-sm text-slate-200 break-all">{r.source_url}</span>
                  {r.source_version && <span className="text-xs text-slate-500">v{r.source_version}</span>}
                </div>
                <p className="text-sm text-slate-400 mt-1">{summary(r.counts)}</p>
                <p className="text-xs text-slate-500 mt-0.5">
                  {new Date(r.started_at).toLocaleString()}
                  {r.started_by_name ? ` by ${r.started_by_name}` : ''}
                </p>
                {r.error && <p className="text-sm text-red-400 mt-1">{r.error}</p>}
                {r.problems?.length > 0 && (
                  <details className="mt-1">
                    <summary className="text-xs text-amber-400 cursor-pointer">
                      {r.problems.length} {r.problems.length === 1 ? 'note' : 'notes'}
                    </summary>
                    <ul className="mt-1 space-y-0.5 text-xs text-slate-400 list-disc pl-5">
                      {r.problems.map((p, i) => <li key={i}>{p}</li>)}
                    </ul>
                  </details>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
