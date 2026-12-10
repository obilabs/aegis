'use client'

import { use, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { ArrowLeftIcon, ArrowTopRightOnSquareIcon } from '@heroicons/react/24/outline'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { STATUS_LABEL, formatDuration, type PersonStatus } from '@/lib/training-report'

interface Person {
  user_id: string
  name: string | null
  email: string
  disabled: boolean
  owes: boolean
  status: PersonStatus
  best_score: number | null
  best_attempt_at: string | null
  best_attempt_seconds: number | null
  attempts: number
  attempts_current: number
  first_attempt_at: string | null
  last_attempt_at: string | null
}

interface Detail {
  article: { id: string; title: string; slug: string; category_slug: string | null; passing_score: number; audience: string }
  summary: { assigned: number; completed: number; passed: number; still_owe: number; completion_rate: number; pass_rate: number; avg_score: number | null }
  people: Person[]
}

const TONE: Record<PersonStatus, 'brand' | 'amber' | 'red' | 'slate'> = {
  passed: 'brand',
  not_passed: 'red',
  retake: 'amber',
  not_started: 'slate',
}

type Filter = 'all' | 'owe' | 'passed'

function fmtDate(v: string | null) {
  return v ? new Date(v).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—'
}

export default function TrainingDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params)
  const [data, setData] = useState<Detail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('all')

  useEffect(() => {
    fetch(`/api/portal/reports/training/${encodeURIComponent(id)}`)
      .then(async res => {
        if (res.status === 403) throw new Error('You do not have permission to view reports.')
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Failed to load this training.')
        return res.json()
      })
      .then(setData)
      .catch(err => setError(err.message))
  }, [id])

  const people = useMemo(() => {
    if (!data) return []
    if (filter === 'owe') return data.people.filter(p => p.owes && p.status !== 'passed')
    if (filter === 'passed') return data.people.filter(p => p.status === 'passed')
    return data.people
  }, [data, filter])

  if (error) {
    return (
      <div className="p-6">
        <p role="alert" className="text-red-400">{error}</p>
        <Link href="/portal/reports/training" className="inline-block mt-4 text-sm text-brand-400 hover:text-brand-300">Back to Training &amp; Quizzes</Link>
      </div>
    )
  }
  if (!data) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="animate-spin rounded-full h-8 w-8 border-2 border-brand-500 border-t-transparent" />
      </div>
    )
  }

  const { article, summary } = data
  const tiles = [
    { label: 'Completion', value: `${summary.completion_rate}%`, note: `${summary.completed} of ${summary.assigned} who must take it` },
    { label: 'Pass rate', value: `${summary.pass_rate}%`, note: `${summary.passed} passed, ${summary.still_owe} still owe it` },
    { label: 'Average score', value: summary.avg_score !== null ? `${summary.avg_score}%` : '—', note: `Best score per person; pass mark ${article.passing_score}%` },
  ]

  return (
    <div className="p-6 space-y-6">
      <div>
        <Link href="/portal/reports/training" className="inline-flex items-center gap-1 text-sm text-slate-400 hover:text-slate-200">
          <ArrowLeftIcon className="h-4 w-4" /> Training &amp; Quizzes
        </Link>
        <div className="flex items-start justify-between gap-4 mt-2">
          <h1 className="text-2xl font-bold text-slate-100">{article.title}</h1>
          {article.category_slug && (
            <Link href={`/portal/kb/${article.category_slug}/${article.slug}`} className="inline-flex items-center gap-1 text-sm text-brand-400 hover:text-brand-300 whitespace-nowrap">
              Open the training <ArrowTopRightOnSquareIcon className="h-4 w-4" />
            </Link>
          )}
        </div>
        <p className="text-sm text-slate-400 mt-1">
          Only attempts on the current version of the quiz count. Everyone the training is required for is listed, plus anyone else who took it.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {tiles.map(t => (
          <div key={t.label} className="bg-slate-800 rounded-lg border border-slate-700 p-5">
            <p className="text-sm text-slate-400">{t.label}</p>
            <p className="text-3xl font-bold text-slate-100 mt-1">{t.value}</p>
            <p className="text-xs text-slate-500 mt-2">{t.note}</p>
          </div>
        ))}
      </div>

      {summary.assigned === 0 && (
        <p className="text-sm text-amber-400">
          Nobody is required to take this training yet, so completion and pass rate are 0%. Choose who it is for under &ldquo;Acknowledgment Audience&rdquo; when editing the article.
        </p>
      )}

      <div className="flex gap-2">
        {(['all', 'owe', 'passed'] as Filter[]).map(f => (
          <Button key={f} size="sm" variant={filter === f ? 'primary' : 'secondary'} aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {f === 'all' ? `Everyone (${data.people.length})` : f === 'owe' ? `Still owe it (${summary.still_owe})` : `Passed (${data.people.filter(p => p.status === 'passed').length})`}
          </Button>
        ))}
      </div>

      <div className="bg-slate-800 rounded-lg border border-slate-700 overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-slate-700 text-slate-400">
              <th className="text-left py-3 px-4 font-medium">Person</th>
              <th className="text-left py-3 px-4 font-medium">Status</th>
              <th className="text-center py-3 px-4 font-medium">Best score</th>
              <th className="text-center py-3 px-4 font-medium">Attempts</th>
              <th className="text-left py-3 px-4 font-medium">Best attempt</th>
              <th className="text-left py-3 px-4 font-medium">Time taken</th>
              <th className="text-left py-3 px-4 font-medium">Last attempt</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-700/50">
            {people.length === 0 && (
              <tr><td colSpan={7} className="py-6 px-4 text-center text-slate-500">Nobody in this list.</td></tr>
            )}
            {people.map(p => (
              <tr key={p.user_id}>
                <td className="py-3 px-4">
                  <p className="text-slate-200">{p.name || p.email}</p>
                  {p.name && <p className="text-xs text-slate-500">{p.email}</p>}
                  <div className="flex gap-1 mt-1">
                    {!p.owes && <Badge tone="slate">Not required</Badge>}
                    {p.disabled && <Badge tone="slate">Disabled account</Badge>}
                  </div>
                </td>
                <td className="py-3 px-4"><Badge tone={TONE[p.status]}>{STATUS_LABEL[p.status]}</Badge></td>
                <td className="py-3 px-4 text-center text-slate-200">{p.best_score !== null ? `${p.best_score}%` : '—'}</td>
                <td className="py-3 px-4 text-center text-slate-400">
                  {p.attempts}
                  {p.attempts !== p.attempts_current && <span className="block text-xs text-slate-500">{p.attempts_current} on this version</span>}
                </td>
                <td className="py-3 px-4 text-slate-400">{fmtDate(p.best_attempt_at)}</td>
                <td className="py-3 px-4 text-slate-400">{formatDuration(p.best_attempt_seconds) ?? '—'}</td>
                <td className="py-3 px-4 text-slate-400">{fmtDate(p.last_attempt_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
