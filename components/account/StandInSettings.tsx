'use client'

/**
 * My Account > "Away? Choose a stand-in": the person picks who decides their
 * approvals while they are away (from, until, optional note), sees their
 * current and upcoming stand-ins, and ends their own. It writes the same
 * delegation_transfers row Settings > Delegation does, for approvals only,
 * through /api/portal/me/stand-in (lib/stand-ins.ts).
 */
import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'

interface StandIn {
  id: string
  delegate_name: string
  starts_at: string
  ends_at: string
  reason: string | null
  set_by_admin: boolean
  active_now: boolean
}
interface StandingInFor { id: string; delegator_name: string; starts_at: string; ends_at: string }
interface Person { id: string; name: string; email: string }

const INPUT =
  'w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-lg text-slate-200 ' +
  'focus:outline-none focus:ring-2 focus:ring-brand-500/50 sm:text-sm'

/** A Date as the value of a datetime-local input, in local time. */
function localInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export function StandInSettings() {
  const [standIns, setStandIns] = useState<StandIn[]>([])
  const [standingInFor, setStandingInFor] = useState<StandingInFor[]>([])
  const [people, setPeople] = useState<Person[]>([])
  const [loaded, setLoaded] = useState(false)
  const [delegate, setDelegate] = useState('')
  const [from, setFrom] = useState(() => localInput(new Date()))
  const [until, setUntil] = useState(() => localInput(new Date(Date.now() + 7 * 86400000)))
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const load = useCallback(async () => {
    const res = await fetch('/api/portal/me/stand-in')
    if (res.ok) {
      const data = await res.json()
      setStandIns(data.standIns)
      setStandingInFor(data.standingInFor)
      setPeople(data.people)
    }
    setLoaded(true)
  }, [])
  useEffect(() => { load() }, [load])

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setMsg(null)
    try {
      const res = await fetch('/api/portal/me/stand-in', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          delegate_id: delegate,
          starts_at: new Date(from).toISOString(),
          ends_at: new Date(until).toISOString(),
          reason: note,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'The stand-in did not save')
      setMsg({ ok: true, text: 'Saved. Your stand-in can approve or reject your requests in that time.' })
      setDelegate('')
      setNote('')
      await load()
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'The stand-in did not save' })
    } finally {
      setBusy(false)
    }
  }

  async function end(id: string) {
    setMsg(null)
    const res = await fetch(`/api/portal/me/stand-in/${id}`, { method: 'DELETE' })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      setMsg({ ok: false, text: data.error || 'The stand-in did not end' })
    }
    await load()
  }

  return (
    <section className="stand-in bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-4">
      <div>
        <h2 className="text-sm font-semibold text-slate-200">Away? Choose a stand-in</h2>
        <p className="text-xs text-slate-400 mt-1">
          While you are away, your stand-in approves or rejects the requests waiting for you. Their decisions are
          recorded as made for you.
        </p>
      </div>

      {loaded && standIns.length > 0 && (
        <ul className="space-y-2">
          {standIns.map(s => (
            <li key={s.id} className="flex items-start justify-between gap-3 text-sm bg-slate-800/50 rounded-lg p-3">
              <div>
                <p className="text-slate-200">
                  {s.delegate_name}{' '}
                  {s.active_now ? <Badge tone="emerald">Now</Badge> : <Badge tone="slate">Upcoming</Badge>}
                </p>
                <p className="text-xs text-slate-400">{when(s.starts_at)} until {when(s.ends_at)}</p>
                {s.reason && <p className="text-xs text-slate-500">{s.reason}</p>}
                {s.set_by_admin && <p className="text-xs text-slate-500">Set by an administrator</p>}
              </div>
              <Button variant="secondary" size="sm" onClick={() => end(s.id)}>End</Button>
            </li>
          ))}
        </ul>
      )}
      {loaded && standIns.length === 0 && <p className="text-sm text-slate-500">You have no stand-in.</p>}

      {standingInFor.length > 0 && (
        <div className="text-xs text-slate-400 space-y-1">
          {standingInFor.map(s => (
            <p key={s.id}>You stand in for {s.delegator_name}: {when(s.starts_at)} until {when(s.ends_at)}.</p>
          ))}
        </div>
      )}

      <form onSubmit={save} className="space-y-3">
        <div>
          <label htmlFor="stand-in-person" className="block text-xs font-medium text-slate-400 mb-1">Stand-in</label>
          <select id="stand-in-person" required value={delegate} onChange={e => setDelegate(e.target.value)} className={INPUT}>
            <option value="">Choose a person</option>
            {people.map(p => <option key={p.id} value={p.id}>{p.name}{p.name !== p.email ? ` (${p.email})` : ''}</option>)}
          </select>
        </div>
        <div className="grid sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="stand-in-from" className="block text-xs font-medium text-slate-400 mb-1">From</label>
            <input id="stand-in-from" type="datetime-local" required value={from} onChange={e => setFrom(e.target.value)} className={INPUT} />
          </div>
          <div>
            <label htmlFor="stand-in-until" className="block text-xs font-medium text-slate-400 mb-1">Until</label>
            <input id="stand-in-until" type="datetime-local" required value={until} onChange={e => setUntil(e.target.value)} className={INPUT} />
          </div>
        </div>
        <div>
          <label htmlFor="stand-in-note" className="block text-xs font-medium text-slate-400 mb-1">Note (optional)</label>
          <input id="stand-in-note" type="text" maxLength={500} value={note} onChange={e => setNote(e.target.value)} className={INPUT}
            placeholder="For example: on holiday" />
        </div>
        {msg && <p className={`text-sm ${msg.ok ? 'text-emerald-400' : 'text-red-400'}`}>{msg.text}</p>}
        <Button type="submit" disabled={busy || !delegate} isLoading={busy}>Save stand-in</Button>
      </form>
    </section>
  )
}
