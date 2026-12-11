'use client'

/**
 * License costs: what the licenses people hold cost, for the people the
 * viewer may see. Who that is (yourself; your line down; your department;
 * everyone for admins and roles with "See everyone's license costs") is
 * decided on the server (lib/license-cost-visibility.ts). This page only shows
 * what the route returns: filters are sent to the server, never applied here.
 */
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { BILLING_PERIOD_LABELS, type BillingPeriod } from '@/lib/services-display'

interface Amount { currency: string | null; amount: number }
interface Summary { licenses: number; monthly: Amount[]; once: Amount[]; no_cost: number; no_period: number }
interface Line {
  license_id: string
  license_name: string
  service_id: string
  service_name: string
  cost: string | null
  currency_code: string | null
  billing_period: BillingPeriod | null
  monthly: number | null
  asset: { id: string; name: string } | null
}
interface PersonCosts {
  contact_id: string
  name: string
  former: boolean
  is_self: boolean
  department_name: string | null
  job_title: string | null
  lines: Line[]
  summary: Summary
}
interface ServiceCosts {
  service_id: string
  service_name: string
  seats: number
  lines: Array<Line & { holder: string; former: boolean }>
  summary: Summary
}
interface GroupCosts { id: string | null; name: string; people: number; licensed_people: number; summary: Summary }
type GroupBy = 'person' | 'service' | 'job_title' | 'department'
interface View {
  scope: { kind: 'everyone' | 'limited' | 'none'; reason: string }
  people: PersonCosts[]
  unassigned_devices: { lines: Line[]; summary: Summary } | null
  services: ServiceCosts[]
  summary: Summary
  filters: { people: Array<{ id: string; name: string; former: boolean }>; departments: Array<{ id: string; name: string }> }
  /** Everyone view only. */
  by_job_title: GroupCosts[] | null
  /** Everyone view, or a department head's own departments. */
  by_department: GroupCosts[] | null
}

function GroupTable({ groups, label }: { groups: GroupCosts[]; label: string }) {
  if (groups.length === 0) return <p className="text-sm text-slate-500">Nobody to count.</p>
  return (
    <div className="space-y-3">
      {groups.map(g => (
        <section key={g.id ?? `none-${g.name}`} className="bg-slate-800 rounded-lg border border-slate-700 p-4" aria-label={`${label}: ${g.name}`}>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className={`font-semibold ${g.id === null && /^No /.test(g.name) ? 'text-slate-400 italic' : 'text-slate-100'}`}>{g.name}</h2>
              <p className="text-xs text-slate-500">
                {g.people} {g.people === 1 ? 'person' : 'people'} · {g.licensed_people} with a license
              </p>
            </div>
            <Totals summary={g.summary} compact />
          </div>
        </section>
      ))}
    </div>
  )
}

const money = (a: Amount) => `${a.currency ? `${a.currency} ` : ''}${a.amount.toFixed(2)}`

function Totals({ summary, compact = false }: { summary: Summary; compact?: boolean }) {
  const parts: string[] = []
  if (summary.monthly.length) parts.push(`${summary.monthly.map(money).join(' + ')} a month`)
  if (summary.once.length) parts.push(`${summary.once.map(money).join(' + ')} one-off`)
  const missing: string[] = []
  if (summary.no_cost) missing.push(`${summary.no_cost} license${summary.no_cost === 1 ? ' has' : 's have'} no cost`)
  if (summary.no_period) missing.push(`${summary.no_period} ${summary.no_period === 1 ? 'has' : 'have'} no billing period`)
  return (
    <div className={compact ? 'text-sm' : ''}>
      <span className="text-slate-100 font-medium">{parts.length ? parts.join(', ') : summary.licenses ? 'No cost to total' : 'No licenses'}</span>
      {missing.length > 0 && (
        <span className="block text-xs text-amber-300 mt-0.5">{missing.join('; ')}: left out of the total</span>
      )}
    </div>
  )
}

function Cost({ line }: { line: Line }) {
  if (line.cost === null) return <Badge tone="amber">Cost not entered</Badge>
  const seat = `${line.currency_code ? `${line.currency_code} ` : ''}${Number(line.cost).toFixed(2)}`
  if (!line.billing_period) return <span className="text-slate-300">{seat} <span className="text-amber-300 text-xs">(no billing period)</span></span>
  if (line.billing_period === 'once') return <span className="text-slate-300">{seat} one-off</span>
  return (
    <span className="text-slate-300">
      {seat} {BILLING_PERIOD_LABELS[line.billing_period]}
      {line.billing_period === 'year' && line.monthly !== null && (
        <span className="text-slate-500 text-xs"> ({money({ currency: line.currency_code, amount: line.monthly })} a month)</span>
      )}
    </span>
  )
}

function LineRow({ line, holder }: { line: Line; holder?: { name: string; former: boolean } }) {
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2">
      <div className="min-w-0">
        <span className="text-slate-200">{holder ? holder.name : line.service_name}</span>
        {holder?.former && <Badge tone="red" className="ml-2">Former</Badge>}
        <span className="text-slate-400"> · {line.license_name}</span>
        {line.asset && <span className="text-slate-500 text-xs"> · device {line.asset.name}</span>}
      </div>
      <Cost line={line} />
    </li>
  )
}

export default function LicenseCostsPage() {
  const [view, setView] = useState<View | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [groupBy, setGroupBy] = useState<GroupBy>('person')
  const [person, setPerson] = useState('')
  const [department, setDepartment] = useState('')
  const [options, setOptions] = useState<View['filters'] | null>(null)

  useEffect(() => {
    const qs = new URLSearchParams()
    if (person) qs.set('person', person)
    if (department) qs.set('department', department)
    setLoading(true)
    setError('')
    fetch(`/api/portal/license-costs${qs.size ? `?${qs}` : ''}`)
      .then(async res => {
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'Could not load license costs')
        setView(data)
        // The choices come from the unfiltered view, so a filter never hides the others.
        if (!person && !department) setOptions(data.filters)
      })
      .catch(e => setError(e.message))
      .finally(() => setLoading(false))
  }, [person, department])

  const filters = options ?? view?.filters
  const selectClass = 'bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 w-full sm:w-auto'

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <Link href="/portal/requests" className="text-sm text-slate-400 hover:text-slate-200">&larr; Service Requests</Link>
          <h1 className="text-2xl font-bold text-white mt-1">License costs</h1>
          <p className="text-slate-400 mt-1">What the licenses people hold cost, per seat and as a monthly equivalent.</p>
        </div>
        <Link href="/portal/kb/aegis-guide-people-access/aegis-license-costs" className="text-sm text-brand-400 hover:underline">Who sees what</Link>
      </div>

      {view?.scope.reason && <p className="text-sm text-slate-300">{view.scope.reason}</p>}
      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}

      {view && view.scope.kind !== 'none' && (
        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-3">
          <div className="flex flex-wrap gap-1 bg-slate-800 rounded-lg p-1 self-start">
            <Button size="sm" variant={groupBy === 'person' ? 'primary' : 'ghost'} onClick={() => setGroupBy('person')}>By person</Button>
            <Button size="sm" variant={groupBy === 'service' ? 'primary' : 'ghost'} onClick={() => setGroupBy('service')}>By service</Button>
            {view.by_job_title && (
              <Button size="sm" variant={groupBy === 'job_title' ? 'primary' : 'ghost'} onClick={() => setGroupBy('job_title')}>By job title</Button>
            )}
            {view.by_department && (
              <Button size="sm" variant={groupBy === 'department' ? 'primary' : 'ghost'} onClick={() => setGroupBy('department')}>By department</Button>
            )}
          </div>
          {filters && (groupBy === 'person' || groupBy === 'service') && (filters.people.length > 1 || filters.departments.length > 1) && (<>
          <label className="sr-only" htmlFor="lc-person">Person</label>
          <select id="lc-person" className={selectClass} value={person} onChange={e => setPerson(e.target.value)}>
            <option value="">Everyone in view</option>
            {filters.people.map(p => <option key={p.id} value={p.id}>{p.name}{p.former ? ' (former)' : ''}</option>)}
          </select>
          {filters.departments.length > 0 && (
            <>
              <label className="sr-only" htmlFor="lc-dept">Department</label>
              <select id="lc-dept" className={selectClass} value={department} onChange={e => setDepartment(e.target.value)}>
                <option value="">All departments</option>
                {filters.departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            </>
          )}
          </>)}
        </div>
      )}

      {loading && !view ? (
        <div className="flex items-center justify-center h-40">
          <div className="animate-spin rounded-full h-8 w-8 border-2 border-brand-500 border-t-transparent" />
        </div>
      ) : view && view.scope.kind !== 'none' && (
        <>
          {(groupBy === 'person' || groupBy === 'service') && (
          <section className="bg-slate-800 rounded-lg border border-slate-700 p-4" aria-label="Total">
            <p className="text-xs uppercase tracking-wider text-slate-500 mb-1">
              Total for {view.people.length} {view.people.length === 1 ? 'person' : 'people'}
              {view.unassigned_devices ? ' and unassigned devices' : ''} · {view.summary.licenses} license{view.summary.licenses === 1 ? '' : 's'}
            </p>
            <Totals summary={view.summary} />
            {view.summary.monthly.length > 1 && (
              <p className="text-xs text-slate-500 mt-1">Each currency is totalled on its own; nothing is converted.</p>
            )}
          </section>
          )}

          {groupBy === 'job_title' && view.by_job_title ? (
            <>
              <p className="text-xs text-slate-500">Every person with each job title, whatever the filters above. People with no job title are counted under No job title.</p>
              <GroupTable groups={view.by_job_title} label="Job title" />
            </>
          ) : groupBy === 'department' && view.by_department ? (
            <>
              <p className="text-xs text-slate-500">
                {view.scope.kind === 'everyone'
                  ? 'Every department, whatever the filters above. People with no department are counted under No department.'
                  : 'The departments you head. People above you are not counted.'}
              </p>
              <GroupTable groups={view.by_department} label="Department" />
            </>
          ) : groupBy === 'person' ? (
            <div className="space-y-3">
              {view.people.map(p => (
                <section key={p.contact_id} className="bg-slate-800 rounded-lg border border-slate-700 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h2 className="text-slate-100 font-semibold">
                        {p.name}
                        {p.is_self && <span className="text-slate-500 font-normal"> (you)</span>}
                        {p.former && <Badge tone="red" className="ml-2">Former: still holds a seat</Badge>}
                      </h2>
                      <p className="text-xs text-slate-500">{[p.job_title, p.department_name].filter(Boolean).join(' · ')}</p>
                    </div>
                    <Totals summary={p.summary} compact />
                  </div>
                  {p.lines.length === 0
                    ? <p className="text-sm text-slate-500 mt-2">No licenses.</p>
                    : <ul className="divide-y divide-slate-700/60 mt-2">{p.lines.map((l, i) => <LineRow key={`${l.license_id}-${l.asset?.id ?? i}`} line={l} />)}</ul>}
                </section>
              ))}
              {view.unassigned_devices && (
                <section className="bg-slate-800 rounded-lg border border-amber-500/40 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h2 className="text-slate-100 font-semibold">Unassigned devices</h2>
                      <p className="text-xs text-slate-500">Device licenses on assets with nobody assigned.</p>
                    </div>
                    <Totals summary={view.unassigned_devices.summary} compact />
                  </div>
                  <ul className="divide-y divide-slate-700/60 mt-2">
                    {view.unassigned_devices.lines.map((l, i) => <LineRow key={`${l.license_id}-${l.asset?.id ?? i}`} line={l} />)}
                  </ul>
                </section>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {view.services.length === 0 && <p className="text-sm text-slate-500">No licenses.</p>}
              {view.services.map(s => (
                <section key={s.service_id} className="bg-slate-800 rounded-lg border border-slate-700 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h2 className="text-slate-100 font-semibold">{s.service_name}</h2>
                      <p className="text-xs text-slate-500">{s.seats} seat{s.seats === 1 ? '' : 's'} in view</p>
                    </div>
                    <Totals summary={s.summary} compact />
                  </div>
                  <ul className="divide-y divide-slate-700/60 mt-2">
                    {s.lines.map((l, i) => <LineRow key={`${l.license_id}-${i}`} line={l} holder={{ name: l.holder, former: l.former }} />)}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}
