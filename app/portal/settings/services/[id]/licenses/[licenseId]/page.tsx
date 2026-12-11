'use client'

/**
 * One license of a service (migration 111). Its holders are its seats: each a
 * license_holder link to a person, given and taken back in the People panel.
 */
import Link from 'next/link'
import { use, useCallback, useEffect, useState } from 'react'
import { PeoplePanel } from '@/components/items/PeoplePanel'
import { RelatedPanel } from '@/components/items/RelatedPanel'
import { Badge } from '@/components/ui/Badge'
import { costLabel, seatsFree, seatsFreeLabel, seatsLabel, type BillingPeriod } from '@/lib/services-display'

interface License {
  id: string
  service_id: string
  service_name: string
  name: string
  cost: string | null
  currency_code: string | null
  billing_period: BillingPeriod | null
  seat_count: number | null
  seats_used: number
  renews_on: string | null
  notes: string | null
  is_active: boolean
}

export default function LicensePage({ params }: { params: Promise<{ id: string; licenseId: string }> }) {
  const { id, licenseId } = use(params)
  const [license, setLicense] = useState<License | null>(null)
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch(`/api/portal/settings/services/${id}/licenses/${licenseId}`)
    const data = await res.json().catch(() => ({}))
    if (res.ok) setLicense(data.license)
    else setError(data.error || 'Could not load the license')
    setLoaded(true)
  }, [id, licenseId])

  useEffect(() => { load() }, [load])

  const back = `/portal/settings/services/${id}`
  if (!loaded) return <div className="p-8 text-slate-500">Loading...</div>
  if (!license) {
    return (
      <div className="space-y-4">
        <Link href={back} className="text-sm text-slate-400 hover:text-brand-400">Back to the service</Link>
        <p role="alert" className="text-red-400">{error || 'License not found'}</p>
      </div>
    )
  }

  const full = seatsFree(license.seats_used, license.seat_count) === 0

  return (
    <div className="space-y-6">
      <div>
        <Link href={back} className="text-sm text-slate-400 hover:text-brand-400">Back to {license.service_name}</Link>
        <h1 className="text-2xl font-bold text-slate-100 mt-2">{license.service_name}: {license.name}</h1>
        <div className="flex flex-wrap gap-2 mt-2">
          {license.is_active ? <Badge tone="emerald">Active</Badge> : <Badge tone="slate">Inactive</Badge>}
          {full && <Badge tone="amber">{license.seats_used > (license.seat_count ?? 0) ? 'More holders than seats' : 'All seats taken'}</Badge>}
        </div>
      </div>

      <section className="bg-slate-800 rounded-lg border border-slate-700 p-4" aria-labelledby="license-details">
        <h2 id="license-details" className="text-lg font-semibold text-slate-100 mb-3">Details</h2>
        <dl className="grid grid-cols-1 sm:grid-cols-3 gap-x-6 gap-y-3 text-sm">
          <div>
            <dt className="text-slate-500">Cost</dt>
            <dd className={license.cost === null ? 'text-slate-500' : 'text-slate-200'}>
              {costLabel(license.cost, license.currency_code, license.billing_period)}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">Seats</dt>
            <dd className="text-slate-200">
              {seatsLabel(license.seats_used, license.seat_count)}
              <span className="text-slate-500"> ({seatsFreeLabel(license.seats_used, license.seat_count)})</span>
            </dd>
          </div>
          <div><dt className="text-slate-500">Renews on</dt><dd className="text-slate-200">{license.renews_on || 'Not set'}</dd></div>
          {license.notes && (
            <div className="sm:col-span-3"><dt className="text-slate-500">Notes</dt><dd className="text-slate-200 whitespace-pre-line">{license.notes}</dd></div>
          )}
        </dl>
        <p className="text-xs text-slate-500 mt-3">Change the cost, seats or renewal from the service page.</p>
      </section>

      <PeoplePanel itemType="license" itemId={license.id} roles={['license_holder']} title="Seats" onChange={load} />

      <RelatedPanel itemType="license" itemId={license.id} />
    </div>
  )
}
