'use client'

/**
 * The emergency account's screen. Its session reads as nobody signed in
 * everywhere else (lib/recovery.ts); here it sees the owners and admins and
 * its three powers: reset a sign-in (the person gets a set-password email),
 * move an owner between password and their domain's provider, and make an
 * admin owner while fewer than 2 owners remain. Every action emails every
 * owner and admin.
 */
import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { api, messageOf } from '@/lib/api-client'
import { signOut } from '@/lib/auth-client'

interface Target {
  id: string
  email: string
  name: string | null
  status: string
  is_owner: boolean
  provider_id: string
  provider_name: string
  providers: Array<{ id: string; key: string; name: string }>
}

type Action =
  | { kind: 'reset'; target: Target }
  | { kind: 'provider'; target: Target; provider: { id: string; name: string } }
  | { kind: 'owner'; target: Target }

function describe(a: Action): string {
  const who = a.target.name ? `${a.target.name} (${a.target.email})` : a.target.email
  switch (a.kind) {
    case 'reset': return `Reset the sign-in of ${who}? Their password, two-factor and passkeys are removed, they are signed out everywhere, and they get an email to set a new password.`
    case 'provider': return `Make ${who} sign in with ${a.provider.name}? They are signed out everywhere.`
    case 'owner': return `Make ${who} an owner?`
  }
}

export default function RecoveryPage() {
  const router = useRouter()
  const [email, setEmail] = useState('')
  const [targets, setTargets] = useState<Target[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [pending, setPending] = useState<Action | null>(null)
  const [busy, setBusy] = useState(false)

  async function load() {
    try {
      const data = await api<{ email: string; accounts: Target[] }>('/api/v1/recovery/accounts')
      setEmail(data.email)
      setTargets(data.accounts)
    } catch (err) {
      setError(messageOf(err, 'This screen is for the emergency account only'))
    }
    setLoading(false)
  }
  useEffect(() => { load() }, [])

  async function run() {
    if (!pending) return
    const a = pending
    setPending(null); setBusy(true); setError(''); setNotice('')
    const base = `/api/v1/recovery/accounts/${a.target.id}`
    try {
      if (a.kind === 'reset') {
        await api(`${base}/reset-sign-in`, { method: 'POST' })
        setNotice(`${a.target.email} was signed out everywhere and emailed a link to set a new password.`)
      } else if (a.kind === 'provider') {
        await api(`${base}/sign-in-provider`, { method: 'PUT', json: { sign_in_provider_id: a.provider.id } })
        setNotice(`${a.target.email} now signs in with ${a.provider.name}.`)
      } else {
        await api(`${base}/owner`, { method: 'POST' })
        setNotice(`${a.target.email} is now an owner.`)
      }
      await load()
    } catch (err) {
      setError(messageOf(err, 'That was refused'))
    }
    setBusy(false)
  }

  async function leave() {
    await signOut()
    router.push('/portal/login')
    router.refresh()
  }

  return (
    <div className="min-h-screen bg-slate-900 p-6">
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-slate-100">Emergency access</h1>
            <p className="text-slate-400 mt-1">
              Signed in as the emergency account{email ? ` (${email})` : ''}. Every owner and admin has been emailed,
              and is emailed again for each action here.
            </p>
          </div>
          <Button variant="secondary" onClick={leave}>Sign out</Button>
        </div>

        {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
        {notice && <p role="status" className="text-sm text-emerald-400">{notice}</p>}

        <div className="bg-slate-800 rounded-lg border border-slate-700 divide-y divide-slate-700">
          {loading ? (
            <p className="p-6 text-center text-slate-500">Loading...</p>
          ) : targets.length === 0 ? (
            <p className="p-6 text-sm text-slate-300">There are no owners or admins.</p>
          ) : targets.map(t => (
            <div key={t.id} className="p-4 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-slate-100">{t.name || t.email}</span>
                {t.name && <span className="text-sm text-slate-400">{t.email}</span>}
                <Badge tone={t.is_owner ? 'purple' : 'blue'}>{t.is_owner ? 'Owner' : 'Admin'}</Badge>
                {t.status !== 'active' && <Badge tone="amber">{t.status}</Badge>}
                <span className="text-xs text-slate-500">Signs in with {t.provider_name}</span>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => setPending({ kind: 'reset', target: t })}>
                  Reset sign-in
                </Button>
                {t.is_owner && t.providers.filter(p => p.id !== t.provider_id).map(p => (
                  <Button key={p.id} size="sm" variant="secondary" disabled={busy}
                    onClick={() => setPending({ kind: 'provider', target: t, provider: p })}>
                    Sign in with {p.name}
                  </Button>
                ))}
                {!t.is_owner && (
                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => setPending({ kind: 'owner', target: t })}>
                    Make owner
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
        <p className="text-xs text-slate-500">
          Making an admin owner works only while fewer than 2 owners remain, and only for an admin of at least a day.
        </p>
      </div>

      <Modal open={pending !== null} onClose={() => setPending(null)}>
        <Modal.Header>
          <h2 className="text-lg font-semibold text-slate-100">Are you sure?</h2>
        </Modal.Header>
        <Modal.Body>
          <p className="text-sm text-slate-300">{pending ? describe(pending) : ''}</p>
        </Modal.Body>
        <Modal.Footer>
          <Button variant="ghost" onClick={() => setPending(null)}>Cancel</Button>
          <Button variant="danger" onClick={run}>Go ahead</Button>
        </Modal.Footer>
      </Modal>
    </div>
  )
}
