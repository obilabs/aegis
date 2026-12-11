'use client'

import Link from 'next/link'
import { useParams, useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import { AssetForm, EMPTY_ASSET_FORM, type AssetFormValues } from '@/components/assets/AssetForm'
import { setAssetNotice } from '@/lib/asset-notice'

const asText = (v: unknown) => (v === null || v === undefined ? '' : String(v))

export default function EditAssetPage() {
  const { id } = useParams<{ id: string }>()
  const router = useRouter()
  const [initial, setInitial] = useState<AssetFormValues | null>(null)
  const [loadError, setLoadError] = useState('')

  useEffect(() => {
    fetch(`/api/portal/assets/${id}`)
      .then(r => (r.ok ? r.json() : Promise.reject(r.status)))
      .then(a => setInitial({
        ...EMPTY_ASSET_FORM,
        name: asText(a.name),
        asset_tag: asText(a.asset_tag),
        type_id: asText(a.type_id),
        status: asText(a.status) || 'active',
        make: asText(a.make),
        model: asText(a.model),
        serial_number: asText(a.serial_number),
        hostname: asText(a.hostname),
        company_id: asText(a.company_id),
        contact_id: asText(a.contact_id),
        warranty_expire: asText(a.warranty_expire).slice(0, 10),
        notes: asText(a.notes),
        ownership: asText(a.ownership) || 'owned',
        owned_by_company_id: asText(a.owned_by_company_id),
        ownership_ends_on: asText(a.ownership_ends_on).slice(0, 10),
      }))
      .catch(() => setLoadError('Asset not found.'))
  }, [id])

  async function save(body: Record<string, string | null>) {
    const res = await fetch(`/api/portal/assets/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) return data.error || 'Failed to save asset'
    // Retiring gives back the asset's device licenses; the asset page says which.
    if (data.released_message) setAssetNotice(id, data.released_message)
    router.push(`/portal/assets/${id}`)
  }

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div className="flex items-center gap-4">
        <Link
          href={`/portal/assets/${id}`}
          aria-label="Back to the asset"
          className="p-2 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition-colors"
        >
          <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" d="M10.5 19.5 3 12m0 0 7.5-7.5M3 12h18" />
          </svg>
        </Link>
        <div>
          <h1 className="text-2xl font-bold text-white">Edit Asset</h1>
          <p className="text-slate-400 mt-1">{initial?.name || ' '}</p>
        </div>
      </div>

      {loadError && <p role="alert" className="text-red-400">{loadError}</p>}
      {initial && (
        <AssetForm initial={initial} submitLabel="Save changes" cancelHref={`/portal/assets/${id}`} onSubmit={save} />
      )}
    </div>
  )
}
