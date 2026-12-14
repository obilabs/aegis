'use client'

/**
 * One service (migration 111): its details, applications, licenses, people
 * (service owner, owners, experts) and related items. Admins change it; staff
 * can look.
 */
import Link from 'next/link'
import { use, useCallback, useEffect, useState } from 'react'
import { PeoplePanel } from '@/components/items/PeoplePanel'
import { RelatedPanel } from '@/components/items/RelatedPanel'
import { ServiceForm, emptyServiceForm, type ServiceFormValue } from '@/components/services/ServiceForm'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { api, messageOf } from '@/lib/api-client'
import {
  APPROVAL_CHAIN_HELP, APPROVAL_CHAIN_LABELS, REQUEST_HANDLING_LABELS, type ApprovalChain, type RequestHandling,
} from '@/lib/request-routing'
import {
  BILLING_PERIODS,
  BILLING_PERIOD_LABELS,
  LICENSE_HOLDER_KINDS,
  LICENSE_HOLDER_KIND_LABELS,
  DEFAULT_SEAT_UNIT,
  SEAT_COUNT_NOT_ENTERED,
  SERVICE_KIND_LABELS,
  SYNC_FILLED_LICENSE_FIELDS,
  costLabel,
  isOverLimit,
  isSynced,
  seatsLabel,
  sourceLabel,
  type BillingPeriod,
  type LicenseHolderKind,
  type SeatLimit,
  type ServiceKind,
} from '@/lib/services-display'

interface Application {
  id: string
  name: string
  description: string | null
  access_levels: string[] | null
  requires_approval: boolean | null
  provisioning_notes: string | null
  is_active: boolean
}

interface License {
  id: string
  name: string
  cost: string | null
  currency_code: string | null
  billing_period: BillingPeriod | null
  seat_limit: SeatLimit
  seat_count: number | null
  seat_unit: string
  assigned_to: LicenseHolderKind
  seats_used: number
  renews_on: string | null
  notes: string | null
  is_active: boolean
  source: string
  last_synced_at: string | null
}

interface Service {
  id: string
  name: string
  description: string | null
  kind: ServiceKind | null
  vendor_id: string | null
  vendor_name: string | null
  request_handling: RequestHandling
  approval_chain: ApprovalChain | null
  login_url: string | null
  notes: string | null
  is_active: boolean
  applications: Application[]
  licenses: License[]
}

const inputClass =
  'w-full px-3 py-2 bg-slate-900 border border-slate-600 rounded-lg text-slate-200 focus:border-brand-500 focus:outline-none'
const th = 'text-left p-3 text-xs font-medium text-slate-400 uppercase tracking-wider'

const emptyApp = { name: '', description: '', access_levels: 'Standard', requires_approval: true, provisioning_notes: '' }
const emptyLicense = {
  name: '', cost: '', currency_code: '', billing_period: '' as BillingPeriod | '',
  seat_count: '', unlimited: false, seat_unit: DEFAULT_SEAT_UNIT, assigned_to: 'people' as LicenseHolderKind, renews_on: '', notes: '',
}

/**
 * The license form as sent: a number means a fixed count, Unlimited means no
 * limit, and both empty means the count is not entered yet. The server checks
 * the same (parseLicense in lib/services.ts). On a license a sync created,
 * the fields it fills are read-only and are not sent.
 */
function licenseBody(f: typeof emptyLicense, synced: boolean) {
  const { unlimited, ...rest } = f
  const seat_limit: SeatLimit = unlimited ? 'unlimited' : f.seat_count.trim() ? 'fixed' : 'not_entered'
  const body: Record<string, unknown> = { ...rest, seat_limit, seat_count: unlimited ? '' : f.seat_count }
  if (synced) for (const k of SYNC_FILLED_LICENSE_FIELDS) delete body[k]
  return body
}

export default function ServicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params)
  const [service, setService] = useState<Service | null>(null)
  const [canEdit, setCanEdit] = useState(false)
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState(false)

  const [editing, setEditing] = useState(false)
  const [form, setForm] = useState<ServiceFormValue>(emptyServiceForm)
  const [appForm, setAppForm] = useState<typeof emptyApp | null>(null)
  const [appEditing, setAppEditing] = useState<string | null>(null)
  const [licForm, setLicForm] = useState<typeof emptyLicense | null>(null)
  const [licEditing, setLicEditing] = useState<string | null>(null)
  /** The integration a license being edited came from; null when a person entered it. */
  const [licSource, setLicSource] = useState<string | null>(null)
  const [licHolders, setLicHolders] = useState(0)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [orgDefault, setOrgDefault] = useState<ApprovalChain | null>(null)

  useEffect(() => {
    api<{ chain: ApprovalChain }>('/api/v1/settings/request-approvals')
      .then(d => setOrgDefault(d?.chain ?? null))
      .catch(() => setOrgDefault(null))
  }, [])

  const load = useCallback(async () => {
    try {
      const data = await api<{ service: Service; canEdit: boolean }>(`/api/v1/settings/services/${id}`)
      setService(data.service)
      setCanEdit(data.canEdit === true)
    } catch (err) {
      setError(messageOf(err, 'Could not load the service'))
    }
    setLoaded(true)
  }, [id])

  useEffect(() => { load() }, [load])

  async function send(url: string, method: string, body?: unknown): Promise<boolean> {
    setSaving(true)
    setSaveError('')
    try {
      await api(url, { method, json: body })
    } catch (err) {
      setSaving(false)
      setSaveError(messageOf(err, 'That did not save'))
      return false
    }
    setSaving(false)
    await load()
    return true
  }

  const base = `/api/v1/settings/services/${id}`

  function openEdit() {
    if (!service) return
    setForm({
      name: service.name,
      description: service.description || '',
      kind: service.kind || '',
      vendor_id: service.vendor_id || '',
      request_handling: service.request_handling,
      approval_chain: service.approval_chain || '',
      login_url: service.login_url || '',
      notes: service.notes || '',
    })
    setSaveError('')
    setEditing(true)
  }

  async function saveService() {
    if (await send(base, 'PATCH', form)) setEditing(false)
  }

  function openApp(app?: Application) {
    setSaveError('')
    setAppEditing(app?.id ?? null)
    setAppForm(app ? {
      name: app.name,
      description: app.description || '',
      access_levels: (app.access_levels || ['Standard']).join(', '),
      requires_approval: app.requires_approval !== false,
      provisioning_notes: app.provisioning_notes || '',
    } : emptyApp)
  }

  async function saveApp() {
    if (!appForm) return
    const body = {
      ...appForm,
      access_levels: appForm.access_levels.split(',').map(s => s.trim()).filter(Boolean),
    }
    const ok = appEditing
      ? await send(`${base}/applications/${appEditing}`, 'PATCH', body)
      : await send(`${base}/applications`, 'POST', body)
    if (ok) setAppForm(null)
  }

  function openLicense(l?: License) {
    setSaveError('')
    setLicEditing(l?.id ?? null)
    setLicHolders(l?.seats_used ?? 0)
    setLicSource(l && isSynced(l) ? l.source : null)
    setLicForm(l ? {
      name: l.name,
      cost: l.cost ?? '',
      currency_code: l.currency_code || '',
      billing_period: l.billing_period || '',
      seat_count: l.seat_count === null ? '' : String(l.seat_count),
      unlimited: l.seat_limit === 'unlimited',
      seat_unit: l.seat_unit,
      assigned_to: l.assigned_to,
      renews_on: l.renews_on || '',
      notes: l.notes || '',
    } : emptyLicense)
  }

  async function saveLicense() {
    if (!licForm) return
    const body = licenseBody(licForm, licSource !== null)
    const ok = licEditing
      ? await send(`${base}/licenses/${licEditing}`, 'PATCH', body)
      : await send(`${base}/licenses`, 'POST', body)
    if (ok) setLicForm(null)
  }

  if (!loaded) return <div className="p-8 text-slate-500">Loading...</div>
  if (!service) {
    return (
      <div className="space-y-4">
        <Link href="/portal/settings/services" className="text-sm text-slate-400 hover:text-brand-400">Back to services</Link>
        <p role="alert" className="text-red-400">{error || 'Service not found'}</p>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div>
        <Link href="/portal/settings/services" className="text-sm text-slate-400 hover:text-brand-400">Back to services</Link>
        <div className="flex items-start justify-between gap-4 mt-2">
          <div>
            <h1 className="text-2xl font-bold text-slate-100">{service.name}</h1>
            <div className="flex flex-wrap gap-2 mt-2">
              {service.kind && <Badge tone="blue">{SERVICE_KIND_LABELS[service.kind]}</Badge>}
              {service.is_active ? <Badge tone="emerald">Active</Badge> : <Badge tone="slate">Inactive</Badge>}
            </div>
          </div>
          {canEdit && (
            <div className="flex gap-2">
              <Button variant="secondary" onClick={openEdit}>Edit</Button>
              {service.is_active ? (
                <Button variant="ghost" onClick={() => send(base, 'DELETE')}>Deactivate</Button>
              ) : (
                <Button variant="ghost" onClick={() => send(base, 'PATCH', { is_active: true })}>Activate</Button>
              )}
            </div>
          )}
        </div>
      </div>

      {saveError && !editing && !appForm && !licForm && <p role="alert" className="text-sm text-red-400">{saveError}</p>}

      <section className="bg-slate-800 rounded-lg border border-slate-700 p-4" aria-labelledby="service-details">
        <h2 id="service-details" className="text-lg font-semibold text-slate-100 mb-3">Details</h2>
        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3 text-sm">
          <div><dt className="text-slate-500">Vendor</dt><dd className="text-slate-200">{service.vendor_name || 'None (in-house)'}</dd></div>
          <div><dt className="text-slate-500">Kind</dt><dd className="text-slate-200">{service.kind ? SERVICE_KIND_LABELS[service.kind] : 'Not set'}</dd></div>
          <div>
            <dt className="text-slate-500">Who approves</dt>
            <dd className="text-slate-200">
              {service.approval_chain
                ? APPROVAL_CHAIN_LABELS[service.approval_chain]
                : `The organization default${orgDefault ? `: ${APPROVAL_CHAIN_LABELS[orgDefault]}` : ''}`}
              {(service.approval_chain || orgDefault) && (
                <p className="text-xs text-slate-500 mt-0.5">{APPROVAL_CHAIN_HELP[(service.approval_chain || orgDefault)!]}</p>
              )}
            </dd>
          </div>
          <div><dt className="text-slate-500">Who does the work</dt><dd className="text-slate-200">{REQUEST_HANDLING_LABELS[service.request_handling]}</dd></div>
          <div>
            <dt className="text-slate-500">Login URL</dt>
            <dd className="text-slate-200 break-all">
              {service.login_url
                ? <a href={service.login_url} target="_blank" rel="noopener noreferrer" className="hover:text-brand-400">{service.login_url}</a>
                : 'Not set'}
            </dd>
          </div>
          {service.description && (
            <div className="sm:col-span-2"><dt className="text-slate-500">Description</dt><dd className="text-slate-200 whitespace-pre-line">{service.description}</dd></div>
          )}
          {service.notes && (
            <div className="sm:col-span-2"><dt className="text-slate-500">Notes</dt><dd className="text-slate-200 whitespace-pre-line">{service.notes}</dd></div>
          )}
        </dl>
      </section>

      <section className="bg-slate-800 rounded-lg border border-slate-700" aria-labelledby="service-apps">
        <div className="p-4 border-b border-slate-700 flex items-center justify-between">
          <h2 id="service-apps" className="text-lg font-semibold text-slate-100">Applications</h2>
          {canEdit && <Button variant="secondary" size="sm" onClick={() => openApp()}>Add application</Button>}
        </div>
        {service.applications.length === 0 ? (
          <p className="p-4 text-sm text-slate-500">No applications yet. Add what people ask for, such as Outlook or Teams.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead><tr className="border-b border-slate-700">
                <th className={th}>Name</th><th className={th}>Access levels</th><th className={th}>Approval</th><th className={th}>Status</th>
                {canEdit && <th className={`${th} text-right`}>Actions</th>}
              </tr></thead>
              <tbody className="divide-y divide-slate-700">
                {service.applications.map(a => (
                  <tr key={a.id}>
                    <td className="p-3 text-sm">
                      <p className="text-slate-200">{a.name}</p>
                      {a.description && <p className="text-xs text-slate-500">{a.description}</p>}
                    </td>
                    <td className="p-3 text-sm text-slate-300">{(a.access_levels || []).join(', ')}</td>
                    <td className="p-3 text-sm text-slate-300">{a.requires_approval === false ? 'Not needed' : 'Needed'}</td>
                    <td className="p-3">{a.is_active ? <Badge tone="emerald">Active</Badge> : <Badge tone="slate">Inactive</Badge>}</td>
                    {canEdit && (
                      <td className="p-3 text-right whitespace-nowrap">
                        <Button variant="ghost" size="sm" onClick={() => openApp(a)}>Edit</Button>
                        {a.is_active ? (
                          <Button variant="ghost" size="sm" onClick={() => send(`${base}/applications/${a.id}`, 'DELETE')}>Deactivate</Button>
                        ) : (
                          <Button variant="ghost" size="sm" onClick={() => send(`${base}/applications/${a.id}`, 'PATCH', { is_active: true })}>Activate</Button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="bg-slate-800 rounded-lg border border-slate-700" aria-labelledby="licenses-heading">
        <div className="p-4 border-b border-slate-700 flex items-center justify-between">
          <h2 id="licenses-heading" className="text-lg font-semibold text-slate-100">Licenses</h2>
          {canEdit && <Button variant="secondary" size="sm" onClick={() => openLicense()}>Add license</Button>}
        </div>
        {service.licenses.length === 0 ? (
          <p className="p-4 text-sm text-slate-500">No licenses yet. Add one to record its cost and who holds a seat.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead><tr className="border-b border-slate-700">
                <th className={th}>License</th><th className={th}>Held by</th><th className={th}>Cost per seat</th><th className={th}>Seats</th><th className={th}>Renews on</th><th className={th}>Status</th>
                {canEdit && <th className={`${th} text-right`}>Actions</th>}
              </tr></thead>
              <tbody className="divide-y divide-slate-700">
                {service.licenses.map(l => (
                  <tr key={l.id}>
                    <td className="p-3 text-sm">
                      <Link href={`/portal/settings/services/${service.id}/licenses/${l.id}`} className="text-slate-200 hover:text-brand-400">{l.name}</Link>
                      {isSynced(l) && <div className="text-xs text-slate-500">{sourceLabel(l)}</div>}
                    </td>
                    <td className="p-3 text-sm text-slate-300">{LICENSE_HOLDER_KIND_LABELS[l.assigned_to]}</td>
                    <td className={`p-3 text-sm ${l.cost === null ? 'text-slate-500' : 'text-slate-300'}`}>
                      {costLabel(l.cost, l.currency_code, l.billing_period)}
                    </td>
                    <td className="p-3 text-sm text-slate-300">
                      {seatsLabel(l)}
                      {isOverLimit(l) && <span className="ml-2"><Badge tone="amber">Over</Badge></span>}
                      {l.seat_limit === 'not_entered' && <span className="ml-2"><Badge tone="amber">{SEAT_COUNT_NOT_ENTERED}</Badge></span>}
                    </td>
                    <td className="p-3 text-sm text-slate-300">{l.renews_on || <span className="text-slate-500">Not set</span>}</td>
                    <td className="p-3">{l.is_active ? <Badge tone="emerald">Active</Badge> : <Badge tone="slate">Inactive</Badge>}</td>
                    {canEdit && (
                      <td className="p-3 text-right whitespace-nowrap">
                        <Button variant="ghost" size="sm" onClick={() => openLicense(l)}>Edit</Button>
                        {isSynced(l) ? null : l.is_active ? (
                          <Button variant="ghost" size="sm" onClick={() => send(`${base}/licenses/${l.id}`, 'DELETE')}>Deactivate</Button>
                        ) : (
                          <Button variant="ghost" size="sm" onClick={() => send(`${base}/licenses/${l.id}`, 'PATCH', { is_active: true })}>Activate</Button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="px-4 pb-4 text-xs text-slate-500">Open a license to give or take back seats, to people or to devices.</p>
      </section>

      <PeoplePanel itemType="service" itemId={service.id} roles={['service_owner', 'owner', 'sme']} onChange={load} />

      <RelatedPanel itemType="service" itemId={service.id} />

      <Modal open={editing} onClose={() => setEditing(false)} size="lg">
        <Modal.Header><h2 className="text-lg font-semibold text-slate-100">Edit service</h2></Modal.Header>
        <Modal.Body className="space-y-4">
          <ServiceForm value={form} onChange={setForm} orgDefault={orgDefault}
            currentVendor={service.vendor_id ? { id: service.vendor_id, name: service.vendor_name || 'Current vendor' } : null} />
          {saveError && <p role="alert" className="text-sm text-red-400">{saveError}</p>}
        </Modal.Body>
        <Modal.Footer>
          <Button variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
          <Button onClick={saveService} isLoading={saving} disabled={!form.name.trim()}>Save</Button>
        </Modal.Footer>
      </Modal>

      <Modal open={appForm !== null} onClose={() => setAppForm(null)}>
        <Modal.Header><h2 className="text-lg font-semibold text-slate-100">{appEditing ? 'Edit application' : 'Add application'}</h2></Modal.Header>
        {appForm && (
          <Modal.Body className="space-y-4">
            <div>
              <label htmlFor="app-name" className="block text-sm font-medium text-slate-300 mb-1">Name *</label>
              <input id="app-name" type="text" value={appForm.name} onChange={e => setAppForm({ ...appForm, name: e.target.value })}
                className={inputClass} placeholder="e.g. Outlook, Teams" />
            </div>
            <div>
              <label htmlFor="app-description" className="block text-sm font-medium text-slate-300 mb-1">Description</label>
              <textarea id="app-description" value={appForm.description} onChange={e => setAppForm({ ...appForm, description: e.target.value })}
                className={inputClass} rows={2} />
            </div>
            <div>
              <label htmlFor="app-levels" className="block text-sm font-medium text-slate-300 mb-1">Access levels</label>
              <input id="app-levels" type="text" value={appForm.access_levels} onChange={e => setAppForm({ ...appForm, access_levels: e.target.value })}
                className={inputClass} placeholder="Standard, Admin" />
              <p className="text-xs text-slate-500 mt-1">Separate levels with commas.</p>
            </div>
            <label className="flex items-center gap-2 text-sm text-slate-300">
              <input type="checkbox" checked={appForm.requires_approval}
                onChange={e => setAppForm({ ...appForm, requires_approval: e.target.checked })}
                className="rounded border-slate-600 bg-slate-800 text-brand-500" />
              Requests need approval
            </label>
            <div>
              <label htmlFor="app-provisioning" className="block text-sm font-medium text-slate-300 mb-1">Provisioning notes</label>
              <textarea id="app-provisioning" value={appForm.provisioning_notes}
                onChange={e => setAppForm({ ...appForm, provisioning_notes: e.target.value })}
                className={inputClass} rows={2} placeholder="Instructions for IT when setting it up" />
            </div>
            {saveError && <p role="alert" className="text-sm text-red-400">{saveError}</p>}
          </Modal.Body>
        )}
        <Modal.Footer>
          <Button variant="ghost" onClick={() => setAppForm(null)}>Cancel</Button>
          <Button onClick={saveApp} isLoading={saving} disabled={!appForm?.name.trim()}>{appEditing ? 'Save' : 'Add application'}</Button>
        </Modal.Footer>
      </Modal>

      <Modal open={licForm !== null} onClose={() => setLicForm(null)}>
        <Modal.Header><h2 className="text-lg font-semibold text-slate-100">{licEditing ? 'Edit license' : 'Add license'}</h2></Modal.Header>
        {licForm && (
          <Modal.Body className="space-y-4">
            {licSource && (
              <p className="text-sm text-slate-400">
                From {licSource}: the name, seats, seat unit and who holds it are filled by the sync and read-only here.
              </p>
            )}
            <div>
              <label htmlFor="lic-name" className="block text-sm font-medium text-slate-300 mb-1">Name *</label>
              <input id="lic-name" type="text" value={licForm.name} onChange={e => setLicForm({ ...licForm, name: e.target.value })}
                readOnly={licSource !== null} className={`${inputClass} read-only:opacity-50`} placeholder="e.g. Business Standard" />
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label htmlFor="lic-cost" className="block text-sm font-medium text-slate-300 mb-1">Cost per seat</label>
                <input id="lic-cost" type="number" min="0" step="0.01" value={licForm.cost}
                  onChange={e => setLicForm({ ...licForm, cost: e.target.value })} className={inputClass} placeholder="Empty: not entered" />
              </div>
              <div>
                <label htmlFor="lic-currency" className="block text-sm font-medium text-slate-300 mb-1">Currency</label>
                <input id="lic-currency" type="text" maxLength={3} value={licForm.currency_code}
                  onChange={e => setLicForm({ ...licForm, currency_code: e.target.value.toUpperCase() })} className={inputClass} placeholder="USD" />
              </div>
              <div>
                <label htmlFor="lic-period" className="block text-sm font-medium text-slate-300 mb-1">Per</label>
                <select id="lic-period" value={licForm.billing_period}
                  onChange={e => setLicForm({ ...licForm, billing_period: e.target.value as BillingPeriod | '' })} className={inputClass}>
                  <option value="">Not set</option>
                  {BILLING_PERIODS.map(p => <option key={p} value={p}>{BILLING_PERIOD_LABELS[p]}</option>)}
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="lic-seats" className="block text-sm font-medium text-slate-300 mb-1">Number of seats</label>
                <div className="flex items-center gap-3">
                  <input id="lic-seats" type="number" min="0" step="1" value={licForm.unlimited ? '' : licForm.seat_count}
                    disabled={licForm.unlimited || licSource !== null}
                    onChange={e => setLicForm({ ...licForm, seat_count: e.target.value })}
                    className={`${inputClass} disabled:opacity-50`} placeholder={licForm.unlimited ? 'Unlimited' : 'Not entered'} />
                  <label className="flex items-center gap-2 text-sm text-slate-300 whitespace-nowrap">
                    <input type="checkbox" checked={licForm.unlimited} disabled={licSource !== null}
                      onChange={e => setLicForm({ ...licForm, unlimited: e.target.checked, seat_count: e.target.checked ? '' : licForm.seat_count })}
                      className="rounded border-slate-600 bg-slate-800 text-brand-500" />
                    Unlimited
                  </label>
                </div>
                <p className="text-xs text-slate-500 mt-1">Leave both empty if you do not know yet; the license is marked until someone fills it in.</p>
              </div>
              <div>
                <label htmlFor="lic-renews" className="block text-sm font-medium text-slate-300 mb-1">Renews on</label>
                <input id="lic-renews" type="date" value={licForm.renews_on}
                  onChange={e => setLicForm({ ...licForm, renews_on: e.target.value })} className={inputClass} />
              </div>
            </div>
            <div>
              <label htmlFor="lic-unit" className="block text-sm font-medium text-slate-300 mb-1">Seat unit</label>
              <input id="lic-unit" type="text" value={licForm.seat_unit} readOnly={licSource !== null}
                onChange={e => setLicForm({ ...licForm, seat_unit: e.target.value })}
                className={`${inputClass} read-only:opacity-50`} placeholder={DEFAULT_SEAT_UNIT} />
              <p className="text-xs text-slate-500 mt-1">What one seat counts: seat, device, employee.</p>
            </div>
            <div>
              <label htmlFor="lic-assigned" className="block text-sm font-medium text-slate-300 mb-1">Held by</label>
              <select id="lic-assigned" value={licForm.assigned_to} disabled={licSource !== null || (licEditing !== null && licHolders > 0)}
                onChange={e => setLicForm({ ...licForm, assigned_to: e.target.value as LicenseHolderKind })} className={`${inputClass} disabled:opacity-50`}>
                {LICENSE_HOLDER_KINDS.map(k => <option key={k} value={k}>{LICENSE_HOLDER_KIND_LABELS[k]}</option>)}
              </select>
              <p className="text-xs text-slate-500 mt-1">
                {licEditing !== null && licHolders > 0
                  ? 'Take back every seat before changing who holds this license.'
                  : 'Devices: the license belongs to a computer (Windows, CAD, kiosk software), not a person.'}
              </p>
            </div>
            <div>
              <label htmlFor="lic-notes" className="block text-sm font-medium text-slate-300 mb-1">Notes</label>
              <textarea id="lic-notes" value={licForm.notes} onChange={e => setLicForm({ ...licForm, notes: e.target.value })}
                className={inputClass} rows={2} />
            </div>
            {saveError && <p role="alert" className="text-sm text-red-400">{saveError}</p>}
          </Modal.Body>
        )}
        <Modal.Footer>
          <Button variant="ghost" onClick={() => setLicForm(null)}>Cancel</Button>
          <Button onClick={saveLicense} isLoading={saving} disabled={!licForm?.name.trim()}>{licEditing ? 'Save' : 'Add license'}</Button>
        </Modal.Footer>
      </Modal>
    </div>
  )
}
