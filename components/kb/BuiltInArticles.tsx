'use client'

import { useCallback, useEffect, useState } from 'react'
import { ArrowDownTrayIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import { hasPending, type BuiltInCounts, type BuiltInSummary } from '@/lib/kb-builtin'

/**
 * Settings > Knowledge Base: the articles Aegis ships, compared with this
 * install. The guide updates itself at startup; templates are added only
 * from here, because a new policy is published and asks staff to
 * acknowledge it. See lib/kb-builtin.ts.
 */

function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

function describe(c: BuiltInCounts): string {
  const parts = [`${c.current} of ${c.total} current`]
  if (c.missing) parts.push(`${c.missing} new`)
  if (c.outdated) parts.push(`${c.outdated} with an update`)
  if (c.edited) parts.push(`${c.edited} edited here, kept as you wrote ${c.edited === 1 ? 'it' : 'them'}`)
  return parts.join(' · ')
}

export function BuiltInArticles() {
  const [status, setStatus] = useState<BuiltInSummary | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<'guide' | 'templates' | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const load = useCallback(async () => {
    setError(null)
    try {
      const res = await fetch('/api/admin/kb/reseed')
      const body = await res.json()
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`)
      setStatus(body.status)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'failed')
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const run = async (what: 'guide' | 'templates') => {
    setBusy(what)
    setMessage(null)
    setError(null)
    try {
      const res = await fetch('/api/admin/kb/reseed', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ what }),
      })
      const body = await res.json()
      if (!res.ok) throw new Error(body.error || Object.values(body.results ?? {}).join('; ') || `HTTP ${res.status}`)
      setStatus(body.after)
      const before: BuiltInCounts = what === 'guide' ? body.before.guide : body.before.templates
      const added = before.missing
      const updated = what === 'guide' ? before.outdated : 0
      setMessage(
        added + updated === 0
          ? 'Nothing to load.'
          : [added ? `${plural(added, 'article')} added` : '', updated ? `${updated} updated` : '']
              .filter(Boolean)
              .join(', ') + '.',
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'failed')
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="bg-slate-900 rounded-xl border border-slate-800 p-6" data-testid="kb-builtin">
      <h2 className="text-lg font-semibold text-slate-100 mb-1">Built-in articles</h2>
      <p className="text-sm text-slate-400 mb-4">
        What this version of Aegis ships. An article you edit here is yours: later versions never overwrite it.
      </p>

      {error && (
        <p className="text-red-400 text-sm mb-3" role="alert">
          Could not load built-in articles: {error}
        </p>
      )}
      {!status && !error && <p className="text-slate-400 text-sm">Loading…</p>}

      {status && (
        <ul className="divide-y divide-slate-800">
          <li className="py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-slate-100 font-medium">Aegis guide</span>
                {hasPending(status.guide) ? <Badge tone="amber">Update ready</Badge> : <Badge tone="emerald">Up to date</Badge>}
              </div>
              <p className="text-sm text-slate-400">{describe(status.guide)}</p>
              <p className="text-xs text-slate-500 mt-0.5">Loads by itself each time Aegis starts.</p>
            </div>
            {hasPending(status.guide) && (
              <Button
                variant="secondary"
                size="sm"
                leftIcon={<ArrowDownTrayIcon className="h-4 w-4" />}
                isLoading={busy === 'guide'}
                disabled={busy !== null}
                onClick={() => run('guide')}
              >
                Load now
              </Button>
            )}
          </li>
          <li className="py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-slate-100 font-medium">Policy, procedure and training templates</span>
                {hasPending(status.templates) ? (
                  <Badge tone="amber">{plural(status.templates.missing, 'new template')}</Badge>
                ) : (
                  <Badge tone="emerald">Up to date</Badge>
                )}
              </div>
              <p className="text-sm text-slate-400">{describe(status.templates)}</p>
              <p className="text-xs text-slate-500 mt-0.5">
                Added only when you choose. New policies are published and ask staff to acknowledge them; new
                procedures arrive as drafts. Templates you have are never changed.
              </p>
            </div>
            {hasPending(status.templates) && (
              <Button
                variant="secondary"
                size="sm"
                leftIcon={<ArrowDownTrayIcon className="h-4 w-4" />}
                isLoading={busy === 'templates'}
                disabled={busy !== null}
                onClick={() => run('templates')}
              >
                Add new templates
              </Button>
            )}
          </li>
        </ul>
      )}

      {message && (
        <p className="text-sm text-emerald-400 mt-3" role="status">
          {message}
        </p>
      )}
    </div>
  )
}
