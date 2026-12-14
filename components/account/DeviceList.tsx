'use client'

/**
 * The devices a person is signed in on (core 0.7.0: a session is a device).
 *
 *   <DeviceList />                 My Account > My devices: your own; sign one
 *                                  device out, or every other device.
 *   <DeviceList accountId={id} />  An administrator's view of a person: their
 *                                  devices and "Sign out everywhere".
 *
 * Reads /api/v1/sessions or /api/v1/accounts/{id}/sessions (core's session
 * shape: no token, no address). Location is shown only when the proxy in
 * front of Aegis reports one.
 */
import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import { api, apiAll, messageOf } from '@/lib/api-client'

interface Device {
  id: string
  person_name: string
  product: string
  client_kind: string
  sign_in_method: string
  device_label: string | null
  location: string | null
  last_active_at: string
  is_current: boolean
}

const APP: Record<string, string> = { web: 'Browser', installed_app: 'Installed app', chat: 'Chat' }
const PRODUCT: Record<string, string> = { aegis: 'Aegis', helios: 'Helios' }
const METHOD: Record<string, string> = {
  credential: 'Password', passkey: 'Passkey', 'email-code': 'Email code', google: 'Google', microsoft: 'Microsoft',
}
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export function DeviceList({ accountId }: { accountId?: string }) {
  const own = !accountId
  const [devices, setDevices] = useState<Device[]>([])
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const load = useCallback(async () => {
    try {
      setDevices(await apiAll<Device>(own ? '/api/v1/sessions' : `/api/v1/accounts/${accountId}/sessions`))
    } catch (err) {
      setMsg({ ok: false, text: messageOf(err, 'The devices could not be loaded') })
    }
    setLoaded(true)
  }, [own, accountId])
  useEffect(() => { load() }, [load])

  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true)
    setMsg(null)
    try {
      await action()
      setMsg({ ok: true, text: done })
    } catch (err) {
      setMsg({ ok: false, text: messageOf(err, 'That did not work') })
    } finally {
      setBusy(false)
    }
    await load()
  }

  const endOne = (d: Device) =>
    run(async () => {
      await api(`/api/v1/sessions/${encodeURIComponent(d.id)}`, { method: 'DELETE' })
      // Signing this device out ends the session the page runs on.
      if (d.is_current) window.location.href = '/portal/login'
    }, 'Signed out.')
  const endOthers = () =>
    run(async () => {
      const r = await api<{ ended: number }>('/api/v1/sessions/end-others', { method: 'POST' })
      return r.ended
    }, 'Your other devices were signed out.')
  const endAll = () =>
    run(() => api(`/api/v1/accounts/${accountId}/sessions/end-all`, { method: 'POST' }), 'Signed out of every device.')

  const others = devices.filter(d => !d.is_current).length

  return (
    <section className="devices bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-200">{own ? 'My devices' : 'Devices'}</h2>
          <p className="text-xs text-slate-400 mt-1">
            {own
              ? 'Where you are signed in. Sign out a device you do not recognise, then change your password.'
              : 'Where this person is signed in.'}
          </p>
        </div>
        {own && others > 0 && (
          <Button variant="secondary" size="sm" disabled={busy} onClick={endOthers}>Sign out other devices</Button>
        )}
        {!own && devices.length > 0 && (
          <Button variant="danger" size="sm" disabled={busy} onClick={endAll}>Sign out everywhere</Button>
        )}
      </div>

      {loaded && devices.length === 0 && <p className="text-sm text-slate-500">Not signed in anywhere.</p>}
      {devices.length > 0 && (
        <ul className="space-y-2">
          {devices.map(d => (
            <li key={d.id} className="device flex items-start justify-between gap-3 text-sm bg-slate-800/50 rounded-lg p-3">
              <div>
                <p className="text-slate-200">
                  {d.device_label || 'Unknown device'}{' '}
                  {d.is_current && <Badge tone="emerald">This device</Badge>}
                </p>
                <p className="text-xs text-slate-400">
                  {d.person_name} · {APP[d.client_kind] ?? d.client_kind} · {PRODUCT[d.product] ?? d.product}
                  {' · '}{METHOD[d.sign_in_method] ?? d.sign_in_method}
                </p>
                <p className="text-xs text-slate-500">
                  Last active {when(d.last_active_at)} · {d.location ? `Around ${d.location}` : 'Location unknown'}
                </p>
              </div>
              {own && (
                <Button variant="secondary" size="sm" disabled={busy} onClick={() => endOne(d)}>Sign out</Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {msg && <p className={`text-sm ${msg.ok ? 'text-emerald-400' : 'text-red-400'}`}>{msg.text}</p>}
    </section>
  )
}
