'use client'

/**
 * Settings > Services (migration 111): what the organization uses. Each
 * service has its applications (what people ask for) and its licenses (cost,
 * seats). Open a service to change it. The organization default for who
 * approves requests lives here too (a service may set its own).
 */
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { ServiceForm, emptyServiceForm, type ServiceFormValue } from '@/components/services/ServiceForm'
import { Modal } from '@/components/ui/Modal'
import {
  APPROVAL_CHAIN_LABELS, REQUEST_HANDLING_LABELS, type ApprovalChain, type RequestHandling,
} from '@/lib/request-routing'
import { SEAT_COUNT_NOT_ENTERED, SERVICE_KIND_LABELS, seatsLabel, type SeatLimit, type ServiceKind } from '@/lib/services-display'

interface ServiceRow {
  id: string
  name: string
  description: string | null
  kind: ServiceKind | null
  vendor_name: string | null
  request_handling: RequestHandling
  approval_chain: ApprovalChain | null
  is_active: boolean
  owner_name: string | null
  owner_is_former: boolean | null
  applications: { id: string; name: string; is_active: boolean }[]
  licenses: { id: string; name: string; is_active: boolean; seat_limit: SeatLimit; seat_count: number | null; assigned_to: string; seats_used: number }[]
}

export default function ServicesSettingsPage() {
  const [services, setServices] = useState<ServiceRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [showInactive, setShowInactive] = useState(false)
  const [adding, setAdding] = useState(false)
  const [form, setForm] = useState<ServiceFormValue>(emptyServiceForm)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [orgDefault, setOrgDefault] = useState<ApprovalChain | null>(null)
  const [defaultChoices, setDefaultChoices] = useState<{ value: ApprovalChain; label: string; help: string }[]>([])
  const [canEditDefault, setCanEditDefault] = useState(false)
  const [defaultDraft, setDefaultDraft] = useState<ApprovalChain | ''>('')
  const [defaultMsg, setDefaultMsg] = useState('')
  const [savingDefault, setSavingDefault] = useState(false)

  async function loadDefault() {
    const res = await fetch('/api/portal/settings/request-approvals')
    const data = await res.json().catch(() => ({}))
    if (res.ok) {
      setOrgDefault(data.chain)
      setDefaultDraft(data.chain)
      setDefaultChoices(data.choices || [])
      setCanEditDefault(data.canEdit === true)
    }
  }

  async function saveDefault() {
    if (!defaultDraft) return
    setSavingDefault(true)
    setDefaultMsg('')
    const res = await fetch('/api/portal/settings/request-approvals', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chain: defaultDraft }),
    })
    const data = await res.json().catch(() => ({}))
    setSavingDefault(false)
    if (res.ok) {
      setOrgDefault(data.chain)
      setDefaultMsg('Saved. Requests already waiting keep their approver.')
    } else {
      setDefaultMsg(data.error || 'That did not save')
    }
  }

  async function load() {
    const res = await fetch('/api/portal/settings/services')
    const data = await res.json().catch(() => ({}))
    if (res.ok) setServices(data.services || [])
    else setError(data.error || 'Could not load services')
    setLoading(false)
  }

  useEffect(() => { load(); loadDefault() }, [])

  async function create() {
    setSaving(true)
    setSaveError('')
    const res = await fetch('/api/portal/settings/services', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(form),
    })
    const data = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) {
      setSaveError(data.error || 'That did not save')
      return
    }
    window.location.href = `/portal/settings/services/${data.id}`
  }

  const visible = showInactive ? services : services.filter(s => s.is_active)

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-100">Services</h1>
          <p className="text-slate-400 mt-1">
            What your organization uses: each service&apos;s applications, licenses and who holds a seat.
          </p>
        </div>
        <Button onClick={() => { setForm(emptyServiceForm); setSaveError(''); setAdding(true) }}>Add service</Button>
      </div>

      <section className="bg-slate-800 rounded-lg border border-slate-700 p-4" aria-labelledby="approval-default">
        <h2 id="approval-default" className="text-lg font-semibold text-slate-100">Who approves requests</h2>
        <p className="text-sm text-slate-400 mt-1">
          The organization default, for every service set to &quot;Use the organization default&quot;. A service can
          choose its own on its page.
        </p>
        {orgDefault && (
          <div className="mt-3 flex flex-wrap items-end gap-3">
            <div>
              <label htmlFor="approval-default-select" className="block text-sm font-medium text-slate-300 mb-1">Default</label>
              <select
                id="approval-default-select"
                value={defaultDraft}
                disabled={!canEditDefault}
                onChange={e => { setDefaultDraft(e.target.value as ApprovalChain); setDefaultMsg('') }}
                className="px-3 py-2 bg-slate-900 border border-slate-600 rounded-lg text-slate-200 focus:border-brand-500 focus:outline-none"
              >
                {defaultChoices.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
              </select>
            </div>
            {canEditDefault && (
              <Button variant="secondary" onClick={saveDefault} isLoading={savingDefault} disabled={defaultDraft === orgDefault}>
                Save default
              </Button>
            )}
          </div>
        )}
        {defaultDraft && (
          <p className="text-xs text-slate-500 mt-2">{defaultChoices.find(c => c.value === defaultDraft)?.help}</p>
        )}
        {defaultMsg && <p role="status" className="text-sm text-slate-300 mt-2">{defaultMsg}</p>}
      </section>

      <div className="flex items-center gap-3">
        <label className="flex items-center gap-2 text-sm text-slate-400">
          <input
            type="checkbox"
            checked={showInactive}
            onChange={e => setShowInactive(e.target.checked)}
            className="rounded border-slate-600 bg-slate-800 text-brand-500"
          />
          Show inactive
        </label>
        {!loading && <span className="text-sm text-slate-500">{visible.length} service{visible.length === 1 ? '' : 's'}</span>}
      </div>

      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}

      <div className="bg-slate-800 rounded-lg border border-slate-700 overflow-x-auto">
        <table className="w-full">
          <thead>
            <tr className="border-b border-slate-700">
              <th className="text-left p-4 text-xs font-medium text-slate-400 uppercase tracking-wider">Service</th>
              <th className="text-left p-4 text-xs font-medium text-slate-400 uppercase tracking-wider">Vendor</th>
              <th className="text-left p-4 text-xs font-medium text-slate-400 uppercase tracking-wider">Applications</th>
              <th className="text-left p-4 text-xs font-medium text-slate-400 uppercase tracking-wider">Licenses</th>
              <th className="text-left p-4 text-xs font-medium text-slate-400 uppercase tracking-wider">Owner</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-700">
            {loading ? (
              <tr><td colSpan={5} className="p-8 text-center text-slate-500">Loading...</td></tr>
            ) : visible.length === 0 ? (
              <tr>
                <td colSpan={5} className="p-8 text-center text-slate-500">
                  No services yet. Add the first one, such as your email and office suite, then its applications and licenses.
                </td>
              </tr>
            ) : visible.map(s => {
              const apps = s.applications.filter(a => a.is_active)
              const lics = s.licenses.filter(l => l.is_active)
              return (
                <tr key={s.id} className="hover:bg-slate-700/50">
                  <td className="p-4">
                    <Link href={`/portal/settings/services/${s.id}`} className="font-medium text-slate-200 hover:text-brand-400">
                      {s.name}
                    </Link>
                    <div className="flex flex-wrap gap-1 mt-1">
                      {s.kind && <Badge tone="blue">{SERVICE_KIND_LABELS[s.kind]}</Badge>}
                      {!s.is_active && <Badge tone="slate">Inactive</Badge>}
                    </div>
                    <p className="text-xs text-slate-500 mt-1">
                      Approves: {s.approval_chain ? APPROVAL_CHAIN_LABELS[s.approval_chain] : `Default${orgDefault ? ` (${APPROVAL_CHAIN_LABELS[orgDefault]})` : ''}`}
                      {' · '}{REQUEST_HANDLING_LABELS[s.request_handling]}
                    </p>
                  </td>
                  <td className="p-4 text-sm text-slate-300">{s.vendor_name || <span className="text-slate-500">None</span>}</td>
                  <td className="p-4 text-sm text-slate-300">
                    {apps.length === 0 ? <span className="text-slate-500">None</span> : apps.map(a => a.name).join(', ')}
                  </td>
                  <td className="p-4 text-sm text-slate-300">
                    {lics.length === 0 ? (
                      <span className="text-slate-500">None</span>
                    ) : (
                      <ul className="space-y-0.5">
                        {lics.map(l => (
                          <li key={l.id}>
                            {l.name}{l.assigned_to === 'devices' && <span className="text-slate-500"> (devices)</span>}{' '}
                            <span className="text-slate-500">({seatsLabel(l)})</span>
                            {l.seat_limit === 'not_entered' && <span className="ml-2"><Badge tone="amber">{SEAT_COUNT_NOT_ENTERED}</Badge></span>}
                          </li>
                        ))}
                      </ul>
                    )}
                  </td>
                  <td className="p-4 text-sm text-slate-300">
                    {s.owner_name ? `${s.owner_name}${s.owner_is_former ? ' (former)' : ''}` : <span className="text-slate-500">No owner</span>}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <Modal open={adding} onClose={() => setAdding(false)} size="lg">
        <Modal.Header>
          <h2 className="text-lg font-semibold text-slate-100">Add service</h2>
        </Modal.Header>
        <Modal.Body className="space-y-4">
          <ServiceForm value={form} onChange={setForm} orgDefault={orgDefault} />
          <p className="text-xs text-slate-500">After adding it, add its applications and licenses and choose its owner.</p>
          {saveError && <p role="alert" className="text-sm text-red-400">{saveError}</p>}
        </Modal.Body>
        <Modal.Footer>
          <Button variant="ghost" onClick={() => setAdding(false)}>Cancel</Button>
          <Button onClick={create} isLoading={saving} disabled={!form.name.trim()}>Add service</Button>
        </Modal.Footer>
      </Modal>
    </div>
  )
}
