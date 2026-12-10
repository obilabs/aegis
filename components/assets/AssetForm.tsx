'use client'

/** The asset form, used by New asset and Edit asset so the two stay identical. */
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { ASSET_OWNERSHIPS, ASSET_OWNERSHIP_LABELS } from '@/lib/asset-schema'

interface Option { id: string; name: string }

// Mirrors ASSET_STATUSES in lib/asset-schema.ts.
const STATUSES = [
  { value: 'active', label: 'Active' },
  { value: 'deployed', label: 'Deployed' },
  { value: 'storage', label: 'In storage' },
  { value: 'retired', label: 'Retired' },
  { value: 'disposed', label: 'Disposed' },
]

const inputClass =
  'w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-lg text-slate-200 placeholder-slate-500 focus:border-brand-500 focus:ring-1 focus:ring-brand-500 outline-none'

export const EMPTY_ASSET_FORM = {
  name: '', asset_tag: '', type_id: '', status: 'active', make: '', model: '', serial_number: '',
  hostname: '', company_id: '', contact_id: '', warranty_expire: '', notes: '',
  ownership: 'owned', owned_by_company_id: '', ownership_ends_on: '',
}
export type AssetFormValues = typeof EMPTY_ASSET_FORM

export function AssetForm({
  initial,
  submitLabel,
  cancelHref,
  onSubmit,
}: {
  initial: AssetFormValues
  submitLabel: string
  cancelHref: string
  /** Receives the form with blanks as null; returns an error message or nothing. */
  onSubmit: (body: Record<string, string | null>) => Promise<string | void>
}) {
  const [form, setForm] = useState(initial)
  const [types, setTypes] = useState<Option[]>([])
  const [companies, setCompanies] = useState<Option[]>([])
  const [contacts, setContacts] = useState<Option[]>([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => { setForm(initial) }, [initial])

  useEffect(() => {
    fetch('/api/portal/settings/asset-types')
      .then(r => (r.ok ? r.json() : { assetTypes: [] }))
      .then(d => setTypes((d.assetTypes || []).filter((t: { is_active?: boolean }) => t.is_active !== false)))
      .catch(() => {})
    fetch('/api/portal/companies')
      .then(r => (r.ok ? r.json() : { companies: [] }))
      .then(d => setCompanies(d.companies || []))
      .catch(() => {})
    fetch('/api/portal/contacts')
      .then(r => (r.ok ? r.json() : { contacts: [] }))
      .then(d => setContacts((d.contacts || []).map((c: { id: string; first_name: string; last_name: string; email?: string }) => ({
        id: c.id,
        name: `${c.first_name} ${c.last_name}${c.email ? ` (${c.email})` : ''}`,
      }))))
      .catch(() => {})
  }, [])

  const set = (key: keyof AssetFormValues) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
      setForm(prev => ({ ...prev, [key]: e.target.value }))

  // Owned by the organization: no owning company and no end date to keep.
  const setOwnership = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const ownership = e.target.value
    setForm(prev => ownership === 'owned'
      ? { ...prev, ownership, owned_by_company_id: '', ownership_ends_on: '' }
      : { ...prev, ownership })
  }
  const notOwned = form.ownership !== 'owned'

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    setError('')
    const body = Object.fromEntries(
      Object.entries(form).map(([k, v]) => [k, v.trim() === '' ? null : v.trim()]),
    )
    const problem = await onSubmit(body).catch(err => (err instanceof Error ? err.message : 'Save failed'))
    if (problem) {
      setError(problem)
      setSaving(false)
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <div className="bg-slate-900 rounded-xl border border-slate-800 p-6 grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="sm:col-span-2">
          <label htmlFor="asset-name" className="block text-sm font-medium text-slate-300 mb-1">Name *</label>
          <input id="asset-name" required maxLength={255} value={form.name} onChange={set('name')} className={inputClass} placeholder="e.g. LAPTOP-042" />
        </div>
        <div>
          <label htmlFor="asset-tag" className="block text-sm font-medium text-slate-300 mb-1">Asset tag</label>
          <input id="asset-tag" maxLength={100} value={form.asset_tag} onChange={set('asset_tag')} className={inputClass} />
        </div>
        <div>
          <label htmlFor="asset-status" className="block text-sm font-medium text-slate-300 mb-1">Status</label>
          <select id="asset-status" value={form.status} onChange={set('status')} className={inputClass}>
            {STATUSES.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="asset-type" className="block text-sm font-medium text-slate-300 mb-1">Type</label>
          <select id="asset-type" value={form.type_id} onChange={set('type_id')} className={inputClass}>
            <option value="">{types.length ? 'No type' : 'No asset types defined yet'}</option>
            {types.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="asset-serial" className="block text-sm font-medium text-slate-300 mb-1">Serial number</label>
          <input id="asset-serial" maxLength={100} value={form.serial_number} onChange={set('serial_number')} className={inputClass} />
        </div>
        <div>
          <label htmlFor="asset-make" className="block text-sm font-medium text-slate-300 mb-1">Make</label>
          <input id="asset-make" maxLength={100} value={form.make} onChange={set('make')} className={inputClass} />
        </div>
        <div>
          <label htmlFor="asset-model" className="block text-sm font-medium text-slate-300 mb-1">Model</label>
          <input id="asset-model" maxLength={100} value={form.model} onChange={set('model')} className={inputClass} />
        </div>
        <div>
          <label htmlFor="asset-hostname" className="block text-sm font-medium text-slate-300 mb-1">Hostname</label>
          <input id="asset-hostname" maxLength={255} value={form.hostname} onChange={set('hostname')} className={inputClass} />
        </div>
        <div>
          <label htmlFor="asset-warranty" className="block text-sm font-medium text-slate-300 mb-1">Warranty expires</label>
          <input id="asset-warranty" type="date" value={form.warranty_expire} onChange={set('warranty_expire')} className={inputClass} />
        </div>
        <div>
          <label htmlFor="asset-company" className="block text-sm font-medium text-slate-300 mb-1">Company</label>
          <select id="asset-company" value={form.company_id} onChange={set('company_id')} className={inputClass}>
            <option value="">None</option>
            {companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="asset-contact" className="block text-sm font-medium text-slate-300 mb-1">Assigned to</label>
          <select id="asset-contact" value={form.contact_id} onChange={set('contact_id')} className={inputClass}>
            <option value="">Unassigned</option>
            {contacts.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="asset-ownership" className="block text-sm font-medium text-slate-300 mb-1">Ownership</label>
          <select id="asset-ownership" value={form.ownership} onChange={setOwnership} className={inputClass}>
            {ASSET_OWNERSHIPS.map(o => <option key={o} value={o}>{ASSET_OWNERSHIP_LABELS[o]}</option>)}
          </select>
          <p className="text-xs text-slate-500 mt-1">
            {notOwned ? 'Your organization uses it; another company owns it.' : 'Your organization owns it.'}
          </p>
        </div>
        {notOwned && (
          <div>
            <label htmlFor="asset-owned-by" className="block text-sm font-medium text-slate-300 mb-1">Owned by *</label>
            <select id="asset-owned-by" required value={form.owned_by_company_id} onChange={set('owned_by_company_id')} className={inputClass}>
              <option value="">Choose the owning company</option>
              {companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
        )}
        {notOwned && (
          <div>
            <label htmlFor="asset-ownership-ends" className="block text-sm font-medium text-slate-300 mb-1">
              {form.ownership === 'vendor_owned' ? 'Vendor takes it back on' : 'Lease or rental ends'}
            </label>
            <input id="asset-ownership-ends" type="date" value={form.ownership_ends_on} onChange={set('ownership_ends_on')} className={inputClass} />
          </div>
        )}
        <div className="sm:col-span-2">
          <label htmlFor="asset-notes" className="block text-sm font-medium text-slate-300 mb-1">Notes</label>
          <textarea id="asset-notes" rows={3} value={form.notes} onChange={set('notes')} className={inputClass} />
        </div>
      </div>

      {error && (
        <div className="bg-red-500/10 border border-red-500/30 rounded-lg p-4" role="alert">
          <p className="text-sm text-red-400">{error}</p>
        </div>
      )}

      <div className="flex items-center justify-end gap-3">
        <Link href={cancelHref} className="px-4 py-2 text-slate-400 hover:text-slate-200">Cancel</Link>
        <Button type="submit" isLoading={saving}>{submitLabel}</Button>
      </div>
    </form>
  )
}
