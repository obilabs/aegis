'use client'

/**
 * Settings > Emergency access: the emergency (recovery) account, the way
 * back in when every owner is locked out (lib/recovery.ts). Owners set it
 * up in three steps: prepare the account (a set-password link), its holder
 * signs in once in a private window and turns on two-factor, then an owner
 * makes it the emergency account and the holder proves it signs in with
 * password and code. Owners remove or replace it here; administrators see
 * its status. Reads and writes /api/v1/recovery.
 */
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { api, messageOf } from '@/lib/api-client'
import { useSession } from '@/lib/auth-client'

interface Status {
  account_id: string
  email: string
  status: string
  has_second_factor: boolean
  last_tested_at: string | null
  test_due: boolean
}

export default function EmergencyAccessPage() {
  const { data: session } = useSession()
  const [status, setStatus] = useState<Status | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [email, setEmail] = useState('')
  const [link, setLink] = useState<{ url: string; email: string } | null>(null)
  const [makeEmail, setMakeEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)

  async function load() {
    try {
      setStatus(await api<Status | null>('/api/v1/recovery'))
    } catch (err) {
      setError(messageOf(err, 'Could not load the emergency account'))
    }
    setLoading(false)
  }
  useEffect(() => { load() }, [])

  async function prepare() {
    setBusy(true); setError(''); setNotice('')
    try {
      const data = await api<{ set_password_url: string; account: { email: string } }>('/api/v1/recovery', {
        method: 'POST', json: { email: email.trim() },
      })
      setLink({ url: data.set_password_url, email: data.account.email })
      setMakeEmail(data.account.email)
      setEmail('')
    } catch (err) {
      setError(messageOf(err, 'Could not prepare the account'))
    }
    setBusy(false)
  }

  async function make() {
    setBusy(true); setError(''); setNotice('')
    try {
      setStatus(await api<Status>('/api/v1/recovery', { method: 'PUT', json: { email: makeEmail.trim() } }))
      setLink(null)
      setNotice('Done. Now sign in with it in a private window, with its password and code, to prove it works.')
    } catch (err) {
      setError(messageOf(err, 'Could not make it the emergency account'))
    }
    setBusy(false)
  }

  async function remove() {
    if (!status) return
    setConfirmRemove(false); setBusy(true); setError(''); setNotice('')
    try {
      await api('/api/v1/recovery', { method: 'DELETE', json: { account_id: status.account_id } })
      setNotice('Removed. The account is kept with no role, and its sessions ended.')
      await load()
    } catch (err) {
      setError(messageOf(err, 'Could not remove the emergency account'))
    }
    setBusy(false)
  }

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-2xl font-bold text-slate-100">Emergency access</h1>
        <p className="text-slate-400 mt-1">
          The emergency account is how you get back in when every owner is locked out: lost phones,
          a single sign-on outage, someone who left. It signs in with a password and a code, never
          with single sign-on, and can do exactly three things: reset an owner&apos;s or admin&apos;s
          sign-in, move an owner onto or off single sign-on, and make an admin owner when fewer
          than 2 owners remain. Every sign-in and action emails all owners and admins.
        </p>
        <p className="text-sm text-slate-500 mt-2">
          Read <Link href="/portal/kb/aegis-emergency-access" className="text-brand-400 hover:text-brand-300">the emergency access guide</Link>{' '}
          before you start. Only an owner can set it up, remove or replace it.
        </p>
      </div>

      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
      {notice && <p role="status" className="text-sm text-emerald-400">{notice}</p>}

      <section className="bg-slate-800 rounded-lg border border-slate-700 p-4 space-y-3">
        <h2 className="text-lg font-semibold text-slate-100">Status</h2>
        {loading ? (
          <p className="text-slate-500">Loading...</p>
        ) : !status ? (
          <p className="text-sm text-slate-300">There is no emergency account. Set one up below.</p>
        ) : (
          <div className="space-y-2 text-sm text-slate-300">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-slate-100">{status.email}</span>
              <Badge tone={status.status === 'active' ? 'emerald' : 'amber'}>{status.status}</Badge>
              {status.has_second_factor ? <Badge tone="emerald">Second factor on</Badge> : <Badge tone="red">No second factor</Badge>}
              {status.test_due && <Badge tone="amber">Test due</Badge>}
            </div>
            <p>
              Last tested: {status.last_tested_at ? new Date(status.last_tested_at).toLocaleString() : 'never'}.{' '}
              Sign in with it at least every 90 days to make sure the password and code still work.
            </p>
            <div className="flex flex-wrap gap-2 pt-1">
              <Button variant="danger" size="sm" disabled={busy} onClick={() => setConfirmRemove(true)}>Remove</Button>
            </div>
            <p className="text-xs text-slate-500">
              To replace it: prepare the new account below, remove this one, then make the new one the emergency account.
            </p>
          </div>
        )}
      </section>

      <section className="bg-slate-800 rounded-lg border border-slate-700 p-4 space-y-4">
        <h2 className="text-lg font-semibold text-slate-100">Set it up</h2>
        <ol className="list-decimal pl-5 space-y-4 text-sm text-slate-300">
          <li className="space-y-2">
            <p>
              Prepare the account. Use an email address that is not anyone&apos;s everyday account and does
              not depend on your single sign-on (for example a separate mailbox kept by two people).
            </p>
            <div className="flex flex-wrap gap-2">
              <input
                type="email"
                value={email}
                onChange={e => setEmail(e.target.value)}
                placeholder="emergency@example.com"
                aria-label="Email of the emergency account"
                className="flex-1 min-w-[16rem] rounded-md border border-slate-600 bg-slate-900 px-3 py-2 text-slate-100"
              />
              <Button disabled={busy || !email.trim()} onClick={prepare}>Prepare</Button>
            </div>
            {link && (
              <div className="rounded-md border border-slate-600 bg-slate-900 p-3 space-y-1">
                <p>Set-password link for {link.email} (works once):</p>
                <code className="block break-all text-xs text-slate-200">{link.url}</code>
              </div>
            )}
          </li>
          <li>
            In a private browser window, open the link, set a long password, sign in and turn on
            two-factor on the account page (or add a passkey). Store the password and backup codes
            somewhere two people can reach, apart from each other.
          </li>
          <li className="space-y-2">
            <p>Make it the emergency account. Its sessions end, so it signs in again with password and code.</p>
            <div className="flex flex-wrap gap-2">
              <input
                type="email"
                value={makeEmail}
                onChange={e => setMakeEmail(e.target.value)}
                placeholder="emergency@example.com"
                aria-label="Email of the prepared account"
                className="flex-1 min-w-[16rem] rounded-md border border-slate-600 bg-slate-900 px-3 py-2 text-slate-100"
              />
              <Button disabled={busy || !makeEmail.trim() || !!status} onClick={make}>Make emergency account</Button>
            </div>
          </li>
          <li>
            Prove it: in a private window, sign in with it (password, then code). You land on the emergency
            screen, and every owner and admin gets an email. If you set Aegis up with your everyday account,
            use the emergency account now to move yourself onto single sign-on.
          </li>
        </ol>
        {session?.user?.email && (
          <p className="text-xs text-slate-500">You are signed in as {session.user.email}.</p>
        )}
      </section>

      <Modal open={confirmRemove} onClose={() => setConfirmRemove(false)}>
        <Modal.Header>
          <h2 className="text-lg font-semibold text-slate-100">Remove the emergency account?</h2>
        </Modal.Header>
        <Modal.Body>
          <p className="text-sm text-slate-300">
            Without it, nobody can get back in if every owner is locked out. The account is kept with no role;
            every owner and admin is told.
          </p>
        </Modal.Body>
        <Modal.Footer>
          <Button variant="ghost" onClick={() => setConfirmRemove(false)}>Cancel</Button>
          <Button variant="danger" onClick={remove}>Remove</Button>
        </Modal.Footer>
      </Modal>
    </div>
  )
}
