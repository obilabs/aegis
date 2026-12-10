'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { AssetForm, EMPTY_ASSET_FORM } from '@/components/assets/AssetForm'

export default function NewAssetPage() {
  const router = useRouter()

  async function create(body: Record<string, string | null>) {
    const res = await fetch('/api/portal/assets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) return data.error || 'Failed to create asset'
    router.push(`/portal/assets/${data.id}`)
  }

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div className="flex items-center gap-4">
        <Link
          href="/portal/assets"
          aria-label="Back to assets"
          className="p-2 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition-colors"
        >
          <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" d="M10.5 19.5 3 12m0 0 7.5-7.5M3 12h18" />
          </svg>
        </Link>
        <div>
          <h1 className="text-2xl font-bold text-white">New Asset</h1>
          <p className="text-slate-400 mt-1">Add hardware or software to the inventory</p>
        </div>
      </div>

      <AssetForm initial={EMPTY_ASSET_FORM} submitLabel="Create Asset" cancelHref="/portal/assets" onSubmit={create} />
    </div>
  )
}
