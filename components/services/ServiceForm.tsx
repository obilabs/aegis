'use client'

/**
 * The fields of a service (migration 111), for adding and editing. The vendor
 * is a company of type Vendor (Companies). "Who approves" is the approval chain
 * for requests for the service's applications (empty: the organization
 * default); request handling says who does the work once approved.
 */
import { useEffect, useState } from 'react'
import { apiAll } from '@/lib/api-client'
import {
  APPROVAL_CHAINS, APPROVAL_CHAIN_HELP, APPROVAL_CHAIN_LABELS, REQUEST_HANDLING, REQUEST_HANDLING_LABELS,
  type ApprovalChain, type RequestHandling,
} from '@/lib/request-routing'
import { SERVICE_KINDS, SERVICE_KIND_LABELS, type ServiceKind } from '@/lib/services-display'

export interface ServiceFormValue {
  name: string
  description: string
  kind: ServiceKind | ''
  vendor_id: string
  request_handling: RequestHandling
  /** Empty: use the organization default. */
  approval_chain: ApprovalChain | ''
  login_url: string
  notes: string
}

export const emptyServiceForm: ServiceFormValue = {
  name: '',
  description: '',
  kind: '',
  vendor_id: '',
  request_handling: 'it_fulfils',
  approval_chain: '',
  login_url: '',
  notes: '',
}

/** What each request-handling choice means, shown under the select. */
export const REQUEST_HANDLING_HELP: Record<RequestHandling, string> = {
  it_fulfils: 'Once approved, the work ticket goes to the IT queue.',
  owner_fulfils: 'Once approved, the work ticket is assigned to the service owner (the IT queue when there is none).',
}

const inputClass =
  'w-full px-3 py-2 bg-slate-900 border border-slate-600 rounded-lg text-slate-200 focus:border-brand-500 focus:outline-none'

interface Company { id: string; name: string; type: string | null }

export function ServiceForm({
  value,
  onChange,
  currentVendor,
  orgDefault,
}: {
  value: ServiceFormValue
  onChange: (v: ServiceFormValue) => void
  /** The vendor already set, shown even when it is not (or no longer) of type Vendor. */
  currentVendor?: { id: string; name: string } | null
  /** The organization default, named in the "Use the organization default" choice. */
  orgDefault?: ApprovalChain | null
}) {
  const [vendors, setVendors] = useState<Company[] | null>(null)

  useEffect(() => {
    apiAll<{ id: string; name: string; company_type: string }>('/api/v1/companies?company_type=vendor')
      .then(rows => setVendors(rows.map(c => ({ id: c.id, name: c.name, type: c.company_type }))))
      .catch(() => setVendors([]))
  }, [])

  const set = <K extends keyof ServiceFormValue>(k: K, v: ServiceFormValue[K]) => onChange({ ...value, [k]: v })
  const options = [...(vendors || [])]
  if (currentVendor && !options.some(v => v.id === currentVendor.id)) options.unshift({ ...currentVendor, type: null })

  return (
    <div className="space-y-4">
      <div>
        <label htmlFor="service-name" className="block text-sm font-medium text-slate-300 mb-1">Name *</label>
        <input id="service-name" type="text" value={value.name} onChange={e => set('name', e.target.value)}
          className={inputClass} placeholder="e.g. Microsoft 365, Payroll, Dental imaging" />
      </div>
      <div>
        <label htmlFor="service-description" className="block text-sm font-medium text-slate-300 mb-1">Description</label>
        <textarea id="service-description" value={value.description} onChange={e => set('description', e.target.value)}
          className={inputClass} rows={2} />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label htmlFor="service-kind" className="block text-sm font-medium text-slate-300 mb-1">Kind</label>
          <select id="service-kind" value={value.kind} onChange={e => set('kind', e.target.value as ServiceKind | '')} className={inputClass}>
            <option value="">Not set</option>
            {SERVICE_KINDS.map(k => <option key={k} value={k}>{SERVICE_KIND_LABELS[k]}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="service-vendor" className="block text-sm font-medium text-slate-300 mb-1">Vendor</label>
          <select id="service-vendor" value={value.vendor_id} onChange={e => set('vendor_id', e.target.value)} className={inputClass}>
            <option value="">{vendors === null ? 'Loading vendors...' : 'None (in-house)'}</option>
            {options.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
          {vendors !== null && vendors.length === 0 && (
            <p className="text-xs text-slate-500 mt-1">No vendors yet: add a company of type Vendor under Companies.</p>
          )}
        </div>
      </div>
      <div>
        <label htmlFor="service-approval-chain" className="block text-sm font-medium text-slate-300 mb-1">
          Who approves
        </label>
        <select id="service-approval-chain" value={value.approval_chain}
          onChange={e => set('approval_chain', e.target.value as ApprovalChain | '')} className={inputClass}>
          <option value="">
            Use the organization default{orgDefault ? ` (${APPROVAL_CHAIN_LABELS[orgDefault]})` : ''}
          </option>
          {APPROVAL_CHAINS.map(c => <option key={c} value={c}>{APPROVAL_CHAIN_LABELS[c]}</option>)}
        </select>
        <p className="text-xs text-slate-500 mt-1">
          {value.approval_chain
            ? APPROVAL_CHAIN_HELP[value.approval_chain]
            : 'Set in Settings > Services for every service without its own.'}{' '}
          Nobody approves their own request, and IT can decide in an approver&apos;s place with a reason.
        </p>
      </div>
      <div>
        <label htmlFor="service-request-handling" className="block text-sm font-medium text-slate-300 mb-1">
          Who does the work
        </label>
        <select id="service-request-handling" value={value.request_handling}
          onChange={e => set('request_handling', e.target.value as RequestHandling)} className={inputClass}>
          {REQUEST_HANDLING.map(h => <option key={h} value={h}>{REQUEST_HANDLING_LABELS[h]}</option>)}
        </select>
        <p className="text-xs text-slate-500 mt-1">{REQUEST_HANDLING_HELP[value.request_handling]}</p>
      </div>
      <div>
        <label htmlFor="service-login-url" className="block text-sm font-medium text-slate-300 mb-1">Login URL</label>
        <input id="service-login-url" type="url" value={value.login_url} onChange={e => set('login_url', e.target.value)}
          className={inputClass} placeholder="https://" />
      </div>
      <div>
        <label htmlFor="service-notes" className="block text-sm font-medium text-slate-300 mb-1">Notes</label>
        <textarea id="service-notes" value={value.notes} onChange={e => set('notes', e.target.value)}
          className={inputClass} rows={3} />
      </div>
    </div>
  )
}
