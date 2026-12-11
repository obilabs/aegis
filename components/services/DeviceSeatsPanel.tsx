'use client'

/**
 * The devices holding a device license (migration 113): each seat is a
 * device_license link from an asset. Admins give and take back seats here;
 * an asset that is retired or deleted gives its seats back by itself.
 * Reads and writes /api/portal/settings/services/[id]/licenses/[licenseId]/devices.
 */
import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { isRetiredAssetStatus } from '@/lib/asset-schema'

interface Device { asset_id: string; name: string; asset_tag: string | null; status: string | null; former: boolean }
interface AssetOption { id: string; name: string; asset_tag: string | null; status: string | null }

const selectClass =
  'w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-sm text-slate-200 focus:border-brand-500 focus:ring-1 focus:ring-brand-500 outline-none'

export function DeviceSeatsPanel({
  serviceId,
  licenseId,
  onChange,
}: {
  serviceId: string
  licenseId: string
  /** Called after a seat is given or taken back (to refresh the seat count). */
  onChange?: () => void
}) {
  const base = `/api/portal/settings/services/${serviceId}/licenses/${licenseId}/devices`
  const [devices, setDevices] = useState<Device[]>([])
  const [canEdit, setCanEdit] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')
  const [adding, setAdding] = useState(false)
  const [assets, setAssets] = useState<AssetOption[] | null>(null)
  const [newAsset, setNewAsset] = useState('')
  const [confirm, setConfirm] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch(base)
    const data = await res.json().catch(() => ({}))
    if (!res.ok) setError(data.error || 'Could not load the devices')
    else {
      setDevices(data.devices || [])
      setCanEdit(data.canEdit === true)
    }
    setLoaded(true)
  }, [base])

  useEffect(() => { load() }, [load])

  async function openAdd() {
    setAdding(true)
    setError('')
    setConfirm(null)
    if (assets === null) {
      const res = await fetch('/api/portal/assets')
      const data = res.ok ? await res.json() : { assets: [] }
      setAssets((data.assets || []).filter((a: AssetOption) => !isRetiredAssetStatus(a.status)))
    }
  }

  async function give(confirmNoFreeSeat: boolean) {
    if (!newAsset) return
    setBusy(true)
    setError('')
    const res = await fetch(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assetId: newAsset, confirm_no_free_seat: confirmNoFreeSeat }),
    })
    const data = await res.json().catch(() => ({}))
    setBusy(false)
    if (res.status === 409 && data.needs_confirm) {
      setConfirm(data.error)
      return
    }
    if (!res.ok) {
      setError(data.error || 'That did not save')
      return
    }
    setConfirm(null)
    setAdding(false)
    setNewAsset('')
    await load()
    onChange?.()
  }

  async function takeBack(d: Device) {
    setBusy(true)
    setError('')
    const res = await fetch(base, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assetId: d.asset_id }),
    })
    const data = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) {
      setError(data.error || 'That did not save')
      return
    }
    await load()
    onChange?.()
  }

  const held = new Set(devices.map(d => d.asset_id))

  return (
    <section className="bg-slate-800 rounded-lg border border-slate-700" aria-labelledby={`devices-${licenseId}`}>
      <div className="p-4 border-b border-slate-700 flex items-center justify-between gap-2">
        <h2 id={`devices-${licenseId}`} className="text-lg font-semibold text-slate-100">Devices</h2>
        {canEdit && !adding && <Button variant="secondary" size="sm" onClick={openAdd}>Give to a device</Button>}
      </div>
      <div className="p-4 space-y-4">
        {!loaded && <p className="text-sm text-slate-500">Loading...</p>}
        {loaded && devices.length === 0 && <p className="text-sm text-slate-500">No device holds this license yet</p>}
        {devices.length > 0 && (
          <ul className="space-y-1">
            {devices.map(d => (
              <li key={d.asset_id} className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <Link href={`/portal/assets/${d.asset_id}`} className="text-slate-200 hover:text-brand-400">{d.name}</Link>
                  {d.asset_tag && <span className="text-slate-500 ml-2">{d.asset_tag}</span>}
                  {d.former && <span className="ml-2"><Badge tone="slate">{d.status || 'removed'}</Badge></span>}
                </div>
                {canEdit && (
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => takeBack(d)} aria-label={`Take back the seat from ${d.name}`}>
                    Take back
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}

        {adding && (
          <div className="space-y-2 border-t border-slate-700 pt-4">
            <div>
              <label htmlFor={`device-asset-${licenseId}`} className="block text-sm font-medium text-slate-300 mb-1">Asset</label>
              <select id={`device-asset-${licenseId}`} value={newAsset}
                onChange={e => { setNewAsset(e.target.value); setConfirm(null) }} className={selectClass}>
                <option value="">{assets === null ? 'Loading assets...' : 'Choose an asset'}</option>
                {(assets || []).filter(a => !held.has(a.id)).map(a => (
                  <option key={a.id} value={a.id}>{a.name}{a.asset_tag ? ` (${a.asset_tag})` : ''}</option>
                ))}
              </select>
              <p className="text-xs text-slate-500 mt-1">Retired and disposed assets are not listed.</p>
            </div>
            {confirm ? (
              <div role="alert" className="bg-amber-500/10 border border-amber-500/20 rounded-lg p-3 text-sm text-amber-300">
                <p>{confirm}</p>
                <div className="flex gap-2 mt-3">
                  <Button size="sm" onClick={() => give(true)} isLoading={busy}>Give it anyway</Button>
                  <Button size="sm" variant="secondary" onClick={() => setConfirm(null)}>Choose another</Button>
                </div>
              </div>
            ) : (
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={() => { setAdding(false); setError('') }}>Cancel</Button>
                <Button size="sm" isLoading={busy} disabled={!newAsset} onClick={() => give(false)}>Give</Button>
              </div>
            )}
          </div>
        )}

        {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
      </div>
    </section>
  )
}
